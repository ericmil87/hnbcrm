import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useMemo, useRef, useState } from "react";
import { UserX, X } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { FunnelCapNotice } from "./FunnelCapNotice";
import { Select, type SelectOption } from "@/components/ui/Select";
import { NO_CONTACT_DAYS_DEFAULT, clampNoContactDays, parseNoContactDays } from "@/lib/noContactDays";
import { NO_CONTACT_PRESET_DAYS, parseSemContato } from "@/lib/funnelFilters";

const CUSTOM = "custom";

/** Texto do chip do filtro ativo. */
export function noContactChipText(days: number): string {
  return days === 1 ? t`Sem contato nosso há 1 dia` : t`Sem contato nosso há ${days} dias`;
}

interface NoContactFilterFieldProps {
  /** `filters.semContato`: `"all"` ou dias como texto. */
  value: string;
  onValueChange: (value: string) => void;
  /** Rótulo visível (folha do celular). */
  label?: string;
  /** Nome acessível quando não há rótulo visível (barra do desktop). */
  ariaLabel?: string;
  /** Muda quando o usuário aperta "Limpar filtros": fecha o prazo livre mesmo com o valor já em "all". */
  resetSignal?: number;
}

/**
 * Filtro "Sem contato nosso": atalhos de 3/7/15/30 dias ou um prazo livre (inteiro 1..365). O texto do
 * prazo livre fica local para apagar e redigitar; só valores válidos vão para a URL.
 */
export function NoContactFilterField({ value, onValueChange, label, ariaLabel, resetSignal }: NoContactFilterFieldProps) {
  const days = parseSemContato(value);
  const isPreset = days !== null && (NO_CONTACT_PRESET_DAYS as readonly number[]).includes(days);
  const [customMode, setCustomMode] = useState(false);
  const custom = customMode || (days !== null && !isPreset);
  const [text, setText] = useState(days === null ? "" : String(days));
  const prevDays = useRef(days);
  useEffect(() => {
    if (days !== null) setText((cur) => (parseNoContactDays(cur) === days ? cur : String(days)));
    else if (prevDays.current !== null) {
      // Filtro limpo de fora (chip, "Limpar filtros"): volta ao estado inicial.
      setCustomMode(false);
      setText("");
    }
    prevDays.current = days;
  }, [days]);

  const firstSignal = useRef(true);
  useEffect(() => {
    if (firstSignal.current) {
      firstSignal.current = false;
      return;
    }
    setCustomMode(false);
    setText("");
  }, [resetSignal]);

  // Sem rótulo visível (barra do desktop), cada opção diz o que filtra, como "Todas prioridades".
  const standalone = !label;
  const options = useMemo<SelectOption[]>(
    () => [
      { value: "all", label: standalone ? t`Sem contato nosso: todos` : t`Qualquer prazo` },
      ...NO_CONTACT_PRESET_DAYS.map((n) => ({
        value: String(n),
        label: standalone ? t`Sem contato nosso há ${n}+ dias` : t`Há ${n} dias ou mais`,
      })),
      { value: CUSTOM, label: standalone ? t`Sem contato nosso: outro…` : t`Outro prazo…` },
    ],
    [standalone]
  );
  const selectValue = custom ? CUSTOM : days === null ? "all" : String(days);

  const commit = () => {
    if (!text.trim()) return;
    const n = clampNoContactDays(text, days ?? NO_CONTACT_DAYS_DEFAULT);
    setText(String(n));
    onValueChange(String(n));
  };

  return (
    <div className="space-y-2">
      <Select
        label={label}
        aria-label={label ? undefined : ariaLabel}
        value={selectValue}
        onValueChange={(next) => {
          if (next === CUSTOM) {
            setCustomMode(true);
            return;
          }
          setCustomMode(false);
          onValueChange(next);
        }}
        options={options}
      />
      {custom && (
        <div className="flex items-center gap-2">
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={3}
            value={text}
            placeholder={String(NO_CONTACT_DAYS_DEFAULT)}
            onChange={(e) => {
              setText(e.target.value);
              const n = parseNoContactDays(e.target.value);
              if (n !== null) onValueChange(String(n));
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              }
            }}
            className="h-11 w-20 rounded-lg border border-border bg-surface-raised px-2 text-base md:text-sm text-text-primary tabular-nums"
            aria-label={t`Dias sem contato nosso`}
          />
          <span className="text-sm text-text-secondary"><Trans>dias ou mais (1 a 365)</Trans></span>
        </div>
      )}
    </div>
  );
}

/** Chip do filtro ativo, com botão para remover (alvo de 44 px). */
export function NoContactChip({ days, onClear }: { days: number; onClear: () => void }) {
  return (
    <span className="inline-flex min-h-11 max-w-full items-center gap-1 rounded-full border border-brand-500 bg-brand-500/10 pl-3 pr-1 text-sm text-brand-500">
      <span className="min-w-0 truncate">{noContactChipText(days)}</span>
      <button
        type="button"
        onClick={onClear}
        aria-label={t`Remover filtro de sem contato`}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-brand-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <X size={16} aria-hidden="true" />
      </button>
    </span>
  );
}

/**
 * Aviso de lista parcial. `readCapped` = a leitura nem chegou a verificar todos os leads (carteira ou
 * etapas demais): texto neutro. Só `truncated` = o corte de 50 por etapa / 200 no total.
 */
export function NoContactTruncatedNotice({ readCapped = false }: { readCapped?: boolean }) {
  return (
    <FunnelCapNotice
      notice={{
        text: readCapped
          ? t`A lista pode estar incompleta: nem todos os leads foram verificados.`
          : t`A lista está incompleta: há mais leads sem contato nosso do que cabem aqui. Use um prazo maior para ver menos leads de cada vez.`,
      }}
    />
  );
}

/** Relógio do aparelho fora do aceito pelo servidor: o filtro não é aplicado. */
export function NoContactClockNotice() {
  return <FunnelCapNotice notice={{ text: t`Confira a data e a hora do aparelho para usar o filtro sem contato.` }} />;
}

/** Aviso de que arquivados não entram no filtro. */
export function NoContactArchivedNotice() {
  return (
    <FunnelCapNotice
      notice={{ text: t`O filtro de sem contato nosso não vale para leads arquivados.` }}
    />
  );
}

/** Nenhum lead no filtro; `withOtherFilters` = há outros filtros ligados juntos. */
export function NoContactEmptyState({ days, withOtherFilters }: { days: number; withOtherFilters: boolean }) {
  const title = withOtherFilters
    ? days === 1
      ? t`Nenhum lead sem contato nosso há 1 dia com os filtros atuais`
      : t`Nenhum lead sem contato nosso há ${days} dias com os filtros atuais`
    : days === 1
      ? t`Nenhum lead sem contato nosso há 1 dia neste funil`
      : t`Nenhum lead sem contato nosso há ${days} dias neste funil`;
  return (
    <EmptyState
      icon={UserX}
      size="sm"
      title={title}
      description={t`Só contam leads em etapas abertas, com ao menos uma mensagem trocada.`}
    />
  );
}
