import { t } from "@lingui/core/macro";

export interface StageBarItem {
  key: string;
  label: string;
  value: number;
  /** Cor da etapa: dado da conta, não token. */
  color: string;
}

export interface StageBarProps {
  /** Na ordem do funil. */
  stages: StageBarItem[];
  /** Prefixo do rótulo acessível (ex.: "Em atendimento por etapa"); os números são acrescentados. */
  label: string;
}

/**
 * Mini-barra por etapa (resumo). As cores padrão das etapas não se distinguem bem entre si, então
 * o rótulo acessível escreve os valores e a tela deve mostrar a legenda na mesma ordem.
 */
export function StageBar({ stages, label }: StageBarProps) {
  const filled = stages.filter((s) => s.value > 0);
  const summary = filled.map((s) => `${s.label}: ${s.value}`).join(", ");
  const empty = t`nenhum`;
  return (
    <div role="img" aria-label={`${label}. ${summary || empty}`} className="flex h-2 w-full gap-0.5">
      {filled.length === 0 ? (
        <span className="w-full rounded-full bg-surface-sunken" />
      ) : (
        filled.map((s) => (
          <span
            key={s.key}
            data-part="stage"
            className="min-w-[3px] rounded-sm first:rounded-l last:rounded-r"
            style={{ flexGrow: s.value, flexBasis: 0, background: s.color }}
          />
        ))
      )}
    </div>
  );
}
