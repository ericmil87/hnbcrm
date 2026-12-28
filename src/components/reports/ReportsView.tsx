/** A tela de Relatórios sem nenhuma leitura: cabeçalho, período, filtros, abas e a nota da conversão. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Download, Info, LayoutDashboard, Link2, Printer, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { CustomizeButton } from "@/components/customize/CustomizeButton";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { PageHeader } from "@/components/ui/PageHeader";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select, type SelectOption } from "@/components/ui/Select";
import { SlideOver } from "@/components/ui/SlideOver";
import { Switch } from "@/components/ui/Switch";
import { TabPanel } from "@/components/ui/Tabs";
import { formatRelative } from "@/lib/format";
import {
  fixedPeriodLink,
  PERIOD_PRESETS,
  periodProblem,
  previousRange,
  shiftDay,
  type DayRange,
  type PeriodChoice,
  type PeriodPreset,
  type PeriodProblem,
} from "@/lib/reportPeriod";
import { cn } from "@/lib/utils";
import { VOCAB } from "@/lib/vocab";
import { PageBar, type PageBarProps } from "./PageBar";
import { rangeText } from "./rangeText";

export type FilterKey = "board" | "source" | "member" | "unit";

export interface PageFilter {
  key: FilterKey;
  /** Nome do filtro ("Funil"). */
  label: string;
  /** Texto de "sem filtro" ("Todos os funis"). */
  all: string;
  value: string;
  options: SelectOption[];
}

export interface ReportsViewProps {
  orgName: string;
  pages: PageBarProps["pages"];
  activePage: string;
  onPageChange: (id: string) => void;
  onCreatePage: () => void;
  /** Só na página própria que a pessoa pode alterar. */
  onRenamePage?: () => void;
  onDeletePage?: () => void;
  /** Hoje, no fuso da conta. */
  today: string;
  choice: PeriodChoice;
  range: DayRange;
  onChoiceChange: (choice: PeriodChoice) => void;
  compare: boolean;
  onCompareChange: (on: boolean) => void;
  filters: PageFilter[];
  onFilterChange: (key: FilterKey, value: string) => void;
  /** Quando chegaram os números; `null` = ainda carregando. */
  updatedAt: number | null;
  now: number;
  isRefreshing: boolean;
  onRefresh: () => void;
  onPrint: () => void;
  /** Ausente = nada para baixar ainda. */
  onDownload?: () => void;
  /** Por que não há o que baixar: os cartões ainda carregam, ou nenhum tem número. */
  downloadBlocked?: "loading" | "empty";
  /** Nota de primeira abertura. */
  showConversionNote: boolean;
  onDismissNote: () => void;
  /** Filtros ao lado do período (computador) ou numa folha (celular). */
  wide: boolean;
  /** A página não tem cartão nenhum. */
  isEmpty: boolean;
  /** Entra no modo Personalizar. */
  onCustomize?: () => void;
  /** Página vazia: Personalizar já com a galeria aberta. */
  onAddCards?: () => void;
  /** Volta do modo Personalizar: o foco vai para o botão. */
  focusCustomize?: boolean;
  /** A grade de cartões. */
  children?: ReactNode;
}

const TABS_ID = "relatorios";

function presetLabel(preset: PeriodPreset): string {
  const labels: Record<PeriodPreset, string> = {
    today: t`Hoje`,
    "7": t`7 dias`,
    "30": t`30 dias`,
    "90": t`90 dias`,
    month: t`Este mês`,
    custom: t`Datas`,
  };
  return labels[preset];
}

export function ReportsView(props: ReportsViewProps) {
  const { orgName, pages, activePage, onPageChange, range, compare, filters, isRefreshing, onRefresh, onPrint, onDownload, downloadBlocked, wide, isEmpty, onCustomize, onAddCards, focusCustomize, children } = props;
  const [sheetOpen, setSheetOpen] = useState(false);
  const active = filters.filter((f) => f.value !== "");
  const applied = active.map((f) => `${f.label}: ${f.options.find((o) => o.value === f.value)?.label ?? ""}`).join(" · ");
  const filterCount = active.length;
  const period = rangeText(range);
  const before = rangeText(previousRange(range));
  const stamp = props.updatedAt === null ? null : formatRelative(props.updatedAt, props.now);
  const reason =
    onDownload || isEmpty || !downloadBlocked
      ? null
      : downloadBlocked === "loading"
        ? t`A planilha fica disponível quando os números terminarem de carregar.`
        : t`Não há números para baixar neste período.`;
  // Os filtros e a página já estão no endereço; o período vai como as datas que estão na tela.
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(fixedPeriodLink(window.location.href, range));
      toast.success(t`Link copiado`);
    } catch {
      toast.error(t`Não foi possível copiar o link.`);
    }
  };

  return (
    <div data-print-page className="w-full max-w-[1920px] space-y-4 md:space-y-5">
      <PageHeader
        title={VOCAB.reports.title}
        className="flex-row items-center justify-between"
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
            <Button variant="secondary" className="min-h-11 min-w-11" aria-label={t`Copiar link deste período`} onClick={copyLink}>
              <Link2 size={18} aria-hidden="true" />
              <span className="hidden lg:inline">
                <Trans>Copiar link deste período</Trans>
              </span>
            </Button>
            <Button variant="secondary" iconOnly className="min-h-11 min-w-11" aria-label={t`Imprimir ou salvar em PDF`} onClick={onPrint}>
              <Printer size={18} aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              className="min-h-11"
              onClick={onDownload}
              disabled={!onDownload}
              aria-describedby={reason ? "relatorios-planilha-motivo" : undefined}
            >
              <Download size={18} aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">
                <Trans>Baixar planilha</Trans>
              </span>
            </Button>
            {onCustomize && <CustomizeButton onClick={onCustomize} autoFocus={focusCustomize} />}
          </div>
        }
      />
      <p className="hidden text-sm text-text-secondary print:block">{[orgName, pages.find((p) => p.id === activePage)?.label, applied].filter(Boolean).join(" · ")}</p>

      <PageBar
        idPrefix={TABS_ID}
        pages={pages}
        active={activePage}
        onChange={onPageChange}
        onCreate={props.onCreatePage}
        onRename={props.onRenamePage}
        onDelete={props.onDeletePage}
        wide={wide}
      />

      {reason && (
        <p id="relatorios-planilha-motivo" className="text-right text-xs text-text-muted print:hidden">
          {reason}
        </p>
      )}

      {/* No celular o período e os filtros acompanham a rolagem, logo abaixo da barra do app. */}
      <div className={cn("flex flex-col gap-3 print:hidden", !wide && "sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-20 bg-surface-base py-2 md:top-16")}>
        <div className="flex flex-wrap items-center gap-2">
          {wide ? (
            <SegmentedControl
              ariaLabel={t`Período`}
              value={props.choice.preset}
              onValueChange={(v) => props.onChoiceChange(nextChoice(v as PeriodPreset, range))}
              options={PERIOD_PRESETS.map((p) => ({ value: p, label: presetLabel(p) }))}
            />
          ) : (
            <>
              <div className="min-w-0 flex-1">
                <Select
                  aria-label={t`Período`}
                  value={props.choice.preset}
                  onValueChange={(v) => props.onChoiceChange(nextChoice(v as PeriodPreset, range))}
                  options={PERIOD_PRESETS.map((p) => ({ value: p, label: presetLabel(p) }))}
                />
              </div>
              <Button variant="secondary" className="min-h-11" onClick={() => setSheetOpen(true)}>
                <SlidersHorizontal size={18} aria-hidden="true" />
                {filterCount > 0 ? <Trans>Filtros ({filterCount})</Trans> : <Trans>Filtros</Trans>}
              </Button>
            </>
          )}
          {wide && <Filters {...props} />}
        </div>
        {props.choice.preset === "custom" && <CustomRange {...props} />}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm text-text-muted tabular-nums">
        <p>{compare ? <Trans>{period}, comparado com {before}.</Trans> : period}</p>
        {/* Sem cartão não há número para carregar nem atualizar. */}
        {!isEmpty && (
          <div className="flex items-center gap-1">
            <p role="status">{stamp === null ? <Trans>Carregando os números</Trans> : <Trans>Atualizado {stamp}</Trans>}</p>
            <Button variant="ghost" className="min-h-11 print:hidden" onClick={onRefresh} disabled={isRefreshing}>
              <RefreshCw size={16} className={cn(isRefreshing && "motion-safe:animate-spin")} aria-hidden="true" />
              <Trans>Atualizar</Trans>
            </Button>
          </div>
        )}
      </div>

      {props.showConversionNote && <ConversionNote onDismiss={props.onDismissNote} />}

      <PagePanel id={activePage} wide={wide}>
        {isEmpty ? (
          <EmptyState
            headingLevel="h2"
            icon={LayoutDashboard}
            title={t`Esta página ainda não tem cartões`}
            description={t`Escolha entre os cartões prontos ou crie o seu.`}
            action={onAddCards && { label: t`Adicionar cartão`, onClick: onAddCards }}
          />
        ) : (
          children
        )}
      </PagePanel>

      {!wide && (
        <SlideOver open={sheetOpen} onClose={() => setSheetOpen(false)} title={t`Filtros`}>
          <div className="flex flex-col gap-4 p-4">
            <Filters {...props} stacked />
            <Button className="min-h-11" onClick={() => setSheetOpen(false)}>
              <Trans>Ver resultados</Trans>
            </Button>
          </div>
        </SlideOver>
      )}
    </div>
  );
}

/** Painel de aba só onde há abas: no celular a página é escolhida num seletor. */
function PagePanel({ id, wide, children }: { id: string; wide: boolean; children: ReactNode }) {
  const className = "[&_section]:break-inside-avoid";
  if (!wide) return <div className={className}>{children}</div>;
  return (
    <TabPanel id={id} idPrefix={TABS_ID} className={className}>
      {children}
    </TabPanel>
  );
}

/** Abrir "Datas" começa do período que já está na tela. */
function nextChoice(preset: PeriodPreset, range: DayRange): PeriodChoice {
  return preset === "custom" ? { preset, range } : { preset };
}

function Filters({
  filters,
  onFilterChange,
  compare,
  onCompareChange,
  stacked = false,
}: Pick<ReportsViewProps, "filters" | "onFilterChange" | "compare" | "onCompareChange"> & { stacked?: boolean }) {
  return (
    <>
      {filters.map((f) => (
        <div key={f.key} className={cn("min-w-0", !stacked && "max-w-56")}>
          <Select
            label={stacked ? f.label : undefined}
            aria-label={stacked ? undefined : f.label}
            value={f.value}
            onValueChange={(v) => onFilterChange(f.key, v)}
            options={[{ value: "", label: f.all }, ...f.options]}
          />
        </div>
      ))}
      <div className={cn("flex min-h-11 items-center", !stacked && "ml-1")}>
        <Switch
          checked={compare}
          onCheckedChange={onCompareChange}
          label={t`Comparar com o período anterior`}
          className="items-center [&_label]:flex [&_label]:min-h-11 [&_label]:items-center"
        />
      </div>
    </>
  );
}

function problemText(problem: PeriodProblem): string {
  switch (problem) {
    case "incomplete":
      return t`Escolha o início e o fim.`;
    case "inverted":
      return t`Escolha um início anterior ou igual ao fim.`;
    case "future":
      return t`O fim não pode passar de hoje.`;
    case "too_long":
      return t`Escolha no máximo 92 dias.`;
  }
}

/** Quanto esperar depois da última tecla: digitar "12" passa por "1", que também é um dia. */
const TYPING_MS = 800;

/**
 * As duas datas só valem juntas: enquanto não servem, a tela fica no período anterior e diz por quê. A escolha
 * vale ao sair do campo, ou um instante depois da última mudança (quem usa o calendário não sai do campo).
 */
function CustomRange({ range, today, onChoiceChange }: Pick<ReportsViewProps, "range" | "today" | "onChoiceChange">) {
  const { from, to } = range;
  const [draft, setDraft] = useState(range);
  useEffect(() => setDraft({ from, to }), [from, to]);
  const problem = periodProblem(draft.from, draft.to, today);
  const pending = problem === null && (draft.from !== from || draft.to !== to);
  const apply = () => {
    if (pending) onChoiceChange({ preset: "custom", range: draft });
  };
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => latest.current(), TYPING_MS);
    return () => clearTimeout(timer);
  }, [pending, draft]);
  return (
    <div>
      <div className="grid max-w-md grid-cols-2 gap-2">
        <Input
          id="relatorios-de"
          type="date"
          label={t`De`}
          value={draft.from}
          max={draft.to || today}
          min={draft.to ? shiftDay(draft.to, -91) : undefined}
          onChange={(e) => setDraft({ ...draft, from: e.target.value })}
          onBlur={apply}
        />
        <Input
          id="relatorios-ate"
          type="date"
          label={t`Até`}
          value={draft.to}
          min={draft.from}
          max={today}
          onChange={(e) => setDraft({ ...draft, to: e.target.value })}
          onBlur={apply}
        />
      </div>
      {problem && (
        <p role="alert" className="mt-1.5 text-sm text-semantic-error">
          {problemText(problem)}
        </p>
      )}
    </div>
  );
}

/** Quem vinha da Central via outra conta de conversão: sem aviso, o número menor pareceria um erro. */
function ConversionNote({ onDismiss }: { onDismiss: () => void }) {
  return (
    <aside
      aria-label={t`O que mudou na conversão`}
      className="flex items-start gap-3 rounded-card border border-border bg-surface-raised p-3 text-sm text-text-secondary print:hidden md:p-4"
    >
      <Info size={18} className="mt-0.5 shrink-0 text-semantic-info" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-text-primary">
          <Trans>A conversão agora acompanha as mesmas pessoas</Trans>
        </p>
        <p className="mt-0.5">
          <Trans>
            Antes, dividíamos o que fechou no período por quem entrou no período, mesmo sendo pessoas diferentes, e a conta podia passar de 100%.
            Agora olhamos só para quem entrou nestas datas e vemos quantos já fecharam. O número pode ficar menor que o de antes, e sobe conforme
            essas pessoas fecham.
          </Trans>
        </p>
      </div>
      <Button variant="ghost" iconOnly className="-m-1.5 min-h-11 min-w-11" aria-label={t`Entendi, não mostrar de novo`} onClick={onDismiss}>
        <X size={18} aria-hidden="true" />
      </Button>
    </aside>
  );
}
