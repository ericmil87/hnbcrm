import { t as tr } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { Copy, Plus, Trash2, UtensilsCrossed } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  addShift, copyDayTo, END_OF_DAY, removeShift, setShift, splitWithLunch, WEEKDAY_NAMES, WEEKDAYS_MON_FRI, WEEK_DISPLAY_ORDER, WEEK_GENERAL_ERROR,
  type WeekForm,
} from "@/lib/agendaWeek";

interface WeeklyHoursEditorProps {
  value: WeekForm;
  onChange: (next: WeekForm) => void;
  /** Mensagens por dia (`weekErrors`). */
  errors?: Record<number, string>;
  disabled?: boolean;
}

/** Editor de horário semanal: turnos por dia, dois turnos com almoço e "copiar para outros dias". Controlado, sem Convex. */
export function WeeklyHoursEditor({ value, onChange, errors = {}, disabled }: WeeklyHoursEditorProps) {
  const [copyFrom, setCopyFrom] = useState<number | null>(null);
  const [targets, setTargets] = useState<number[]>([]);

  const openCopy = (day: number) => {
    setCopyFrom(day);
    setTargets([]);
  };
  const toggle = (d: number) => setTargets((t) => (t.includes(d) ? t.filter((x) => x !== d) : [...t, d]));

  return (
    <div className="space-y-2">
      {errors[WEEK_GENERAL_ERROR] && <p role="alert" className="text-sm text-semantic-error">{errors[WEEK_GENERAL_ERROR]}</p>}
      <ul className="divide-y divide-border rounded-card border border-border">
        {WEEK_DISPLAY_ORDER.map((day) => {
          const shifts = value[day] ?? [];
          const diaNome = WEEKDAY_NAMES[day];
          return (
            <li key={`day:${day}`} className="space-y-2 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-text-primary">{WEEKDAY_NAMES[day]}</p>
                <div className="flex flex-wrap gap-1">
                  {shifts.length === 1 && (
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(splitWithLunch(value, day))}>
                      <UtensilsCrossed size={14} aria-hidden="true" /> <Trans>Pausa para almoço</Trans>
                    </Button>
                  )}
                  {shifts.length > 0 && (
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => openCopy(day)} aria-label={tr`Copiar horário de ${diaNome} para outros dias`}>
                      <Copy size={14} aria-hidden="true" /> <Trans>Copiar</Trans>
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onChange(addShift(value, day))} aria-label={tr`Adicionar turno em ${diaNome}`}>
                    <Plus size={14} aria-hidden="true" /> <Trans>Turno</Trans>
                  </Button>
                </div>
              </div>
              {shifts.length === 0 && <p className="text-sm text-text-muted"><Trans>Fechado</Trans></p>}
              {shifts.map((s, i) => {
                const numeroTurno = i + 1;
                return (
                <div key={`shift:${day}:${i}`} className="flex flex-wrap items-center gap-2">
                  <input
                    type="time"
                    aria-label={tr`${diaNome}, início do turno ${numeroTurno}`}
                    value={s.start}
                    disabled={disabled}
                    onChange={(e) => onChange(setShift(value, day, i, { start: e.target.value }))}
                    className="min-h-11 min-w-[8rem] flex-1 rounded-field border border-border-strong bg-surface-raised px-2 text-base text-text-primary md:text-sm"
                  />
                  <span className="shrink-0 text-text-muted" aria-hidden="true"><Trans>às</Trans></span>
                  {/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (formatação) */}
                  {s.end === END_OF_DAY ? (
                    <Button
                      variant="secondary"
                      className="min-w-[8rem] flex-1 tabular-nums"
                      disabled={disabled}
                      aria-label={tr`${diaNome}, fim do turno ${numeroTurno}: 24:00 (meia-noite). Tocar para escolher outra hora`}
                      onClick={() => onChange(setShift(value, day, i, { end: "23:59" }))}
                    >
                      24:00
                    </Button>
                  ) : (
                    <input
                      type="time"
                      aria-label={tr`${diaNome}, fim do turno ${numeroTurno}`}
                      value={s.end}
                      disabled={disabled}
                      onChange={(e) => onChange(setShift(value, day, i, { end: e.target.value }))}
                      className="min-h-11 min-w-[8rem] flex-1 rounded-field border border-border-strong bg-surface-raised px-2 text-base text-text-primary md:text-sm"
                    />
                  )}
                  {/* eslint-enable lingui/no-unlocalized-strings */}
                  <Button iconOnly size="sm" variant="ghost" className="ml-auto shrink-0" aria-label={tr`Remover turno ${numeroTurno} de ${diaNome}`} disabled={disabled} onClick={() => onChange(removeShift(value, day, i))}>
                    <Trash2 size={16} aria-hidden="true" />
                  </Button>
                </div>
                );
              })}
              {errors[day] && <p role="alert" className="text-sm text-semantic-error">{errors[day]}</p>}
              {copyFrom === day && (
                <div
                  role="group"
                  aria-label={tr`Copiar horário de ${diaNome}`}
                  onKeyDown={(e) => {
                    // Esc fecha só esta escolha: a folha ou o assistente por baixo escutam o mesmo evento no documento.
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setCopyFrom(null);
                    }
                  }}
                  className="space-y-3 rounded-card border border-brand-500/40 bg-surface-sunken p-3"
                >
                  <p className="text-sm text-text-secondary"><Trans>Copiar para quais dias? O que eles já tinham é substituído.</Trans></p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setTargets([...WEEKDAYS_MON_FRI].filter((d) => d !== day))}><Trans>Segunda a sexta</Trans></Button>
                    <Button size="sm" variant="secondary" onClick={() => setTargets(WEEK_DISPLAY_ORDER.filter((d) => d !== day))}><Trans>Todos os dias</Trans></Button>
                  </div>
                  <div role="group" aria-label={tr`Dias de destino`} className="grid grid-cols-2 gap-2">
                    {WEEK_DISPLAY_ORDER.filter((d) => d !== day).map((d) => (
                      <label key={`copy:${d}`} className="flex min-h-11 items-center gap-2 rounded-field border border-border px-3 text-sm text-text-primary">
                        <input type="checkbox" checked={targets.includes(d)} onChange={() => toggle(d)} />
                        {WEEKDAY_NAMES[d]}
                      </label>
                    ))}
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" className="flex-1" onClick={() => setCopyFrom(null)}><Trans>Cancelar</Trans></Button>
                    <Button
                      size="sm"
                      className="flex-1"
                      disabled={targets.length === 0}
                      onClick={() => {
                        onChange(copyDayTo(value, day, targets));
                        setCopyFrom(null);
                      }}
                    >
                      <Trans>Copiar</Trans>
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
