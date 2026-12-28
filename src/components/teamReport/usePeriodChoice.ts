import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import { zonedToday } from "@/lib/agendaZone";
import { choiceParams, choiceRange, DEFAULT_PERIOD, parseChoice, RANGE_PARAMS, type PeriodChoice, type PeriodRange } from "@/lib/teamPeriodView";

export interface PeriodState {
  choice: PeriodChoice;
  range: PeriodRange;
  /** Hoje no fuso da conta, no instante da leitura. */
  today: string;
  onChoiceChange: (choice: PeriodChoice) => void;
}

/**
 * O período da tela, com a URL como fonte (`?periodo=`, e `de`/`ate` nas datas escolhidas). `freeOnly`: só as
 * janelas livres (7 e 30 dias até hoje); outra escolha no endereço cai na padrão, em vez de o servidor recusar.
 */
export function usePeriodChoice({ now, timeZone, freeOnly }: { now: number; timeZone: string; freeOnly: boolean }): PeriodState {
  const [params, setParams] = useSearchParams();
  const today = zonedToday(now, timeZone);
  const search = params.toString();
  const { choice, range } = useMemo(() => {
    const asked = parseChoice(new URLSearchParams(search));
    const allowed = freeOnly && asked.preset !== "7" && asked.preset !== "30" ? DEFAULT_PERIOD : asked;
    return { choice: allowed, range: choiceRange(allowed, today) };
  }, [search, freeOnly, today]);
  const onChoiceChange = useCallback(
    (next: PeriodChoice) =>
      setParams(
        (prev) => {
          const out = new URLSearchParams(prev);
          out.delete(RANGE_PARAMS.from);
          out.delete(RANGE_PARAMS.to);
          for (const [key, value] of Object.entries(choiceParams(next))) out.set(key, value);
          return out;
        },
        { replace: true, preventScrollReset: true }
      ),
    [setParams]
  );
  return { choice, range, today, onChoiceChange };
}
