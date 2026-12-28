import { useState } from "react";
import { t } from "@lingui/core/macro";
import { Input } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { rangeProblem, type PeriodChoice, type PeriodPreset, type PeriodRange } from "@/lib/teamPeriodView";
import { rangeProblemText } from "./periodCopy";

export interface PeriodPickerProps {
  choice: PeriodChoice;
  range: PeriodRange;
  today: string;
  onChoiceChange: (choice: PeriodChoice) => void;
  /** Só 7 e 30 dias (módulo Relatórios desligado na conta). */
  freeOnly?: boolean;
}

/** 7 dias, 30 dias, este mês ou datas à escolha. As datas só valem quando formam um período aceito. */
export function PeriodPicker({ choice, range, today, onChoiceChange, freeOnly = false }: PeriodPickerProps) {
  const [draft, setDraft] = useState<PeriodRange | null>(null);
  const editing = draft !== null || choice.preset === "custom";
  const shown = draft ?? range;
  const problem = draft && rangeProblem(draft, today);
  const options = [
    { value: "7", label: t`7 dias` },
    { value: "30", label: t`30 dias` },
    ...(freeOnly
      ? []
      : [
          { value: "month", label: t`Este mês` },
          { value: "custom", label: t`Datas` },
        ]),
  ];

  const pick = (value: string) => {
    const preset = value as PeriodPreset;
    setDraft(preset === "custom" ? range : null);
    onChoiceChange(preset === "custom" ? { preset, ...range } : { preset });
  };
  const edit = (patch: Partial<PeriodRange>) => {
    const next = { ...shown, ...patch };
    setDraft(next);
    if (rangeProblem(next, today) === null) onChoiceChange({ preset: "custom", ...next });
  };

  return (
    <div className="min-w-0 print:hidden">
      <SegmentedControl
        ariaLabel={t`Período`}
        value={editing ? "custom" : choice.preset}
        onValueChange={pick}
        options={options}
      />
      {editing && !freeOnly && (
        <div className="mt-2">
          <div className="flex gap-2">
            <Input
              type="date"
              label={t`De`}
              className="min-h-11"
              value={shown.fromDay}
              max={today}
              onChange={(e) => edit({ fromDay: e.target.value })}
            />
            <Input
              type="date"
              label={t`Até`}
              className="min-h-11"
              value={shown.toDay}
              max={today}
              onChange={(e) => edit({ toDay: e.target.value })}
            />
          </div>
          {problem && (
            <p role="alert" className="mt-1.5 text-sm text-semantic-error">
              {rangeProblemText(problem)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
