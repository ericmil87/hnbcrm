/**
 * "Criar cartão" em 3 passos: o que medir, como dividir e como mostrar. Não grava nada: devolve as escolhas para o
 * rascunho do Personalizar. A prévia é o próprio cartão salvo (mesmo componente, mesma consulta), no período e com
 * os filtros da página. Ver docs/architecture/dashboard.md, "Criar cartão".
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  Banknote,
  BellRing,
  ChartBar,
  ChartColumn,
  ChartLine,
  Check,
  ChevronDown,
  CircleCheck,
  CircleX,
  Clock,
  Hash,
  Info,
  MessageSquare,
  Percent,
  RectangleHorizontal,
  Table,
  Timer,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { CardSlot } from "@/components/cards/CardGrid";
import { getCardComponent, type CardProps } from "@/components/cards/registry";
import { splitBlocked, useLeadSplit } from "@/components/reports/cards/data";
import { customCardName, metricName, splitName } from "@/components/reports/cards/labels";
import { rangeText } from "@/components/reports/rangeText";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import {
  chooseMetric,
  chooseSplit,
  configOf,
  isSameSplit,
  metricOptions,
  splitOptions,
  viewOptions,
  type BuilderAccount,
  type CardChoice,
  type SplitOption,
} from "@/lib/cardBuilder";
import { formatCount } from "@/lib/format";
import type { LayoutItemConfig } from "@/lib/layoutDraft";
import { cn } from "@/lib/utils";
import { MAX_CARD_TITLE } from "../../../convex/lib/dashboardLayout";
import type { ResolvedLabels } from "../../../convex/lib/orgLabels";
import { cardViewSizes, CUSTOM_CARD_ID, type CardConfig, type CardMetric, type CardSize, type CardView } from "../../../convex/lib/widgetCatalog";

/** Quanto esperar a escolha assentar antes de ler: quem percorre as opções não dispara uma leitura por toque. */
const PREVIEW_MS = 350;

const METRIC_ICON: Record<CardMetric, LucideIcon> = {
  new_leads: UserPlus,
  sales: CircleCheck,
  sales_value: Banknote,
  sales_conversion: Percent,
  lost_leads: CircleX,
  response_time: Timer,
  inbound_messages: MessageSquare,
  ai_help_requests: BellRing,
};
const VIEW_ICON: Record<CardView, LucideIcon> = {
  number: Hash,
  ratio: Percent,
  band: Clock,
  columns: ChartColumn,
  line: ChartLine,
  bars: ChartBar,
  stacked: RectangleHorizontal,
  table: Table,
};

function metricHint(metric: CardMetric): string {
  switch (metric) {
    case "new_leads":
      return t`Quem entrou no período`;
    case "sales":
      return t`O que fechou no período`;
    case "sales_value":
      return t`Soma do valor anotado`;
    case "sales_conversion":
      return t`De quem entrou, quantos fecharam`;
    case "lost_leads":
      return t`O que foi marcado como perdido no período`;
    case "response_time":
      return t`Quanto a pessoa espera`;
    case "inbound_messages":
      return t`O que os clientes escreveram`;
    case "ai_help_requests":
      return t`Quando a IA chamou alguém`;
  }
}

function viewName(view: CardView): string {
  const names: Record<CardView, string> = {
    number: t`Número`,
    ratio: t`Quantos de quantos`,
    band: t`Faixa de tempo`,
    columns: t`Colunas`,
    line: t`Linha`,
    bars: t`Barras`,
    stacked: t`Partes do total`,
    table: t`Tabela`,
  };
  return names[view];
}

function splitLabel({ splitBy, field }: SplitOption, labels: ResolvedLabels): string {
  if (field) return field.name;
  const by = splitName({ splitBy }, labels, undefined);
  return by ? t`Por ${by}` : t`Só o total`;
}

function splitGroups(options: SplitOption[]): { title: string; options: SplitOption[] }[] {
  const pick = (...ids: SplitOption["splitBy"][]) => options.filter((o) => ids.includes(o.splitBy));
  return [
    { title: t`Básico`, options: pick("total") },
    { title: t`No tempo`, options: pick("day") },
    { title: t`Quem e onde`, options: pick("member", "source") },
    { title: t`Seus campos personalizados`, options: pick("custom_field") },
  ].filter((g) => g.options.length > 0);
}

export interface BuilderPage {
  id: string;
  label: string;
}

export interface CardBuilderProps {
  account: BuilderAccount;
  /** Período, filtros e palavras da página. */
  card: Omit<CardProps, "widgetId" | "size" | "config">;
  /** Reabrir um cartão criado. */
  editing?: { choice: CardChoice; title?: string; size: CardSize };
  /** Onde o cartão novo pode entrar; ao editar, ele fica onde está. */
  pages: readonly BuilderPage[];
  pageId: string;
  onCancel: () => void;
  onDone: (config: LayoutItemConfig, pageId: string) => void;
}

type Step = 1 | 2 | 3;

export function CardBuilder({ account, card, editing, pages, pageId, onCancel, onDone }: CardBuilderProps) {
  const { labels, period } = card;
  const [choice, setChoice] = useState<CardChoice>(editing?.choice ?? {});
  const [typed, setTyped] = useState<string | null>(editing?.title ?? null);
  const [destination, setDestination] = useState(pageId);
  const [open, setOpen] = useState<Step | null>(() => (!choice.metric ? 1 : !choice.splitBy ? 2 : null));
  const phone = !useMediaQuery("(min-width: 768px)");
  const rootRef = useRef<HTMLDivElement>(null);
  const headers = useRef(new Map<Step, HTMLButtonElement>());
  const focusNext = useRef<Step | null>(null);

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
    rootRef.current?.scrollIntoView?.({ block: "start" });
  }, []);
  // Quem escolhe pelo teclado segue no passo seguinte; o anterior acabou de recolher.
  useEffect(() => {
    if (focusNext.current === null) return;
    headers.current.get(focusNext.current)?.focus();
    focusNext.current = null;
  });
  const advance = (next: CardChoice, step: Step, expanded: boolean) => {
    setChoice(next);
    setOpen(expanded ? step : null);
    focusNext.current = step;
  };

  const { metric, view } = choice;
  const splits = metric ? splitOptions(metric, account, choice.splitBy) : [];
  const split = splits.find((option) => isSameSplit(option, choice));
  const views = viewOptions(choice, account);
  const config = configOf(choice);
  const autoName = config ? customCardName(config, labels, split?.field?.name) : "";
  const reading = config ? `${config.metric}|${config.splitBy}|${config.fieldKey ?? ""}` : "";
  // Trocar só a forma de mostrar ou o nome não espera: a leitura é a mesma.
  const settled = useDebouncedValue(reading, PREVIEW_MS) === reading;
  const range = rangeText(period);
  const ownName = typed?.trim() && typed.trim() !== autoName ? typed.trim() : undefined;

  const done = () => {
    if (config) onDone({ ...config, ...(ownName ? { title: ownName } : {}) }, destination);
  };
  const submit = (
    <Button size="lg" className={cn("w-full", phone && "shadow-elevated")} onClick={done}>
      {editing ? t`Atualizar cartão` : t`Adicionar à página`}
    </Button>
  );
  const metricLabel = metric && metricName(metric, labels);
  const suggestion = views[0];

  const step = (n: Step, title: string, answer: string | undefined, enabled: boolean, body: ReactNode) => (
    <StepSection
      step={n}
      title={title}
      answer={answer}
      enabled={enabled}
      expanded={open === n}
      onToggle={() => setOpen(open === n ? null : n)}
      headerRef={(node) => {
        if (node) headers.current.set(n, node);
        else headers.current.delete(n);
      }}
    >
      {body}
    </StepSection>
  );

  return (
    <div ref={rootRef} tabIndex={-1} role="region" aria-label={editing ? t`Editar cartão` : t`Criar cartão`} className="max-w-7xl scroll-mt-24 space-y-4 outline-none">
      <PageHeader title={editing ? t`Editar cartão` : t`Criar cartão`} back={{ onClick: onCancel }} />
      <div className="grid items-start gap-4 lg:grid-cols-2 lg:gap-5">
        <div className="min-w-0 space-y-3">
          {step(
            1,
            t`O que medir`,
            metricLabel,
            true,
            <Options label={t`O que medir`}>
              {metricOptions(account, metric).map((id) => (
                <Option key={id} icon={METRIC_ICON[id]} name={metricName(id, labels)} hint={metricHint(id)} selected={id === metric} onClick={() => advance(chooseMetric(choice, id, account), 2, true)} />
              ))}
            </Options>
          )}
          {step(
            2,
            t`Como dividir`,
            split && splitLabel(split, labels),
            metric !== undefined,
            <div className="space-y-3">
              {splitGroups(splits).map(({ title, options }) => (
                <div key={title}>
                  <p className="mb-1.5 text-[13px] font-medium text-text-secondary">{title}</p>
                  <Options label={title}>
                    {options.map((option) => (
                      <Option
                        key={`${option.splitBy}:${option.field?.key ?? ""}`}
                        name={splitLabel(option, labels)}
                        selected={isSameSplit(option, choice)}
                        onClick={() => {
                          const next = chooseSplit(choice, option, account);
                          // Com uma forma só de mostrar não há o que perguntar.
                          advance(next, 3, viewOptions(next, account).length > 1);
                        }}
                      />
                    ))}
                  </Options>
                </div>
              ))}
              {splits.some((s) => s.field) && (
                <p className="text-xs text-text-muted">
                  <Trans>Aparecem os campos de seleção. Campos de texto livre não dá para somar.</Trans>
                </p>
              )}
            </div>
          )}
          {step(
            3,
            t`Como mostrar`,
            view && viewName(view),
            split !== undefined,
            <Options label={t`Como mostrar`}>
              {views.map((id) => (
                <Option key={id} icon={VIEW_ICON[id]} name={viewName(id)} badge={id === suggestion && views.length > 1 ? t`Sugestão` : undefined} selected={id === view} onClick={() => advance({ ...choice, view: id }, 3, false)} />
              ))}
            </Options>
          )}
        </div>

        <section aria-label={t`Prévia`} className="min-w-0 space-y-3 lg:sticky lg:top-20">
          {config ? (
            <>
              <Preview key={reading} settled={settled} card={card} config={config} title={ownName} size={editing && cardViewSizes(config.view).includes(editing.size) ? editing.size : cardViewSizes(config.view)[0]} fieldName={split?.field?.name} />
              <p className="text-xs text-text-muted tabular-nums">
                <Trans>Com os dados da sua conta, no período da página: {range}.</Trans>
              </p>
              <div className="space-y-3 rounded-card border border-border bg-surface-raised p-4 md:p-5">
                <Input
                  id="cartao-nome"
                  label={t`Nome do cartão`}
                  className="min-h-11"
                  autoComplete="off"
                  maxLength={MAX_CARD_TITLE}
                  value={typed ?? autoName}
                  placeholder={autoName}
                  onChange={(e) => setTyped(e.target.value.slice(0, MAX_CARD_TITLE))}
                  onBlur={() => typed !== null && !ownName && setTyped(null)}
                />
                {!editing && pages.length > 1 && (
                  <Select id="cartao-pagina" label={t`Em qual página`} value={destination} onValueChange={setDestination} options={pages.map(({ id, label }) => ({ value: id, label }))} />
                )}
                {!phone && submit}
              </div>
            </>
          ) : (
            <div className="rounded-card border border-border bg-surface-raised p-4 md:p-5">
              <h2 className="text-base font-semibold text-text-primary">{metricLabel ?? t`Prévia`}</h2>
              <p className="mt-1 text-sm text-text-muted">
                {metric ? t`Escolha como dividir e o cartão aparece aqui.` : t`Escolha o que medir e o cartão aparece aqui, já com os seus números.`}
              </p>
            </div>
          )}
        </section>
      </div>
      {phone && config && <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom)+0.5rem)] z-10 rounded-full bg-surface-base">{submit}</div>}
    </div>
  );
}

interface StepSectionProps {
  step: Step;
  title: string;
  answer: string | undefined;
  enabled: boolean;
  expanded: boolean;
  onToggle: () => void;
  headerRef: (node: HTMLButtonElement | null) => void;
  children: ReactNode;
}

/** Passo respondido recolhe e mostra a escolha; tocar reabre. */
function StepSection({ step, title, answer, enabled, expanded, onToggle, headerRef, children }: StepSectionProps) {
  const shut = answer !== undefined && !expanded;
  const panelId = `criar-cartao-passo-${step}`;
  return (
    <section className="rounded-card border border-border bg-surface-raised">
      <h2>
        <button
          ref={headerRef}
          type="button"
          disabled={!enabled}
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          onClick={onToggle}
          className="flex min-h-14 w-full scroll-mt-24 items-center gap-3 rounded-card px-4 py-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
        >
          <span
            aria-hidden="true"
            className={cn(
              "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums",
              shut || expanded ? "bg-brand-600 text-white" : "bg-surface-sunken text-text-secondary"
            )}
          >
            {shut ? <Check size={16} /> : step}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-base font-semibold text-text-primary">{title}</span>
            {shut && <span className="block break-words text-sm font-medium text-text-secondary">{answer}</span>}
          </span>
          {enabled && <ChevronDown size={18} aria-hidden="true" className={cn("shrink-0 text-text-secondary", expanded && "rotate-180")} />}
        </button>
      </h2>
      {expanded && (
        <div id={panelId} className="px-4 pb-4 pt-1">
          {children}
        </div>
      )}
    </section>
  );
}

function Options({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid gap-2 sm:grid-cols-2">
      {children}
    </div>
  );
}

function Option({ icon: Icon, name, hint, badge, selected, onClick }: { icon?: LucideIcon; name: string; hint?: string; badge?: string; selected: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "flex min-h-12 w-full items-center gap-3 rounded-field border px-3 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
        selected ? "border-brand-500 bg-brand-500/10" : "border-border hover:bg-surface-overlay"
      )}
    >
      {Icon && <Icon size={18} aria-hidden="true" className="shrink-0 text-text-secondary" />}
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-medium text-text-primary">{name}</span>
        {hint && <span className="block text-xs text-text-muted">{hint}</span>}
      </span>
      {badge && <span className="shrink-0 text-xs font-medium text-text-secondary">{badge}</span>}
    </button>
  );
}

interface PreviewProps {
  settled: boolean;
  card: CardBuilderProps["card"];
  config: CardConfig;
  title?: string;
  size: CardSize;
  fieldName?: string;
}

/** O cartão de verdade, depois que a escolha assenta. */
function Preview({ settled, card, config, title, size, fieldName }: PreviewProps) {
  const Card = getCardComponent(CUSTOM_CARD_ID);
  if (!settled || !Card) return <Skeleton variant="card" className="h-64" />;
  return (
    <div className="space-y-2">
      <CardSlot {...card} Card={Card} widgetId={CUSTOM_CARD_ID} size={size} config={{ ...config, ...(title ? { title } : {}) }} />
      {fieldName && <FieldGaps card={card} config={config} fieldName={fieldName} />}
    </div>
  );
}

/** Quanto do campo está sem preencher, da mesma leitura do cartão. Com corte não há total certo, e nada é dito. */
function FieldGaps({ card, config, fieldName }: { card: CardBuilderProps["card"]; config: CardConfig; fieldName: string }) {
  const { metric, splitBy, fieldKey } = config;
  const ratio = metric === "sales_conversion";
  const { data } = useLeadSplit(card, metric, splitBy, { fieldKey, when: !splitBlocked(card.filters) });
  const empty = data?.groups.find((g) => g.kind === "empty");
  const missing = (ratio ? empty?.base : empty?.count) ?? 0;
  const whole = (ratio ? data?.total.base : data?.total.count) ?? 0;
  if (!data || data.truncated || missing === 0) return null;
  const part = formatCount(missing);
  const total = formatCount(whole);
  return (
    <p className="flex items-start gap-2 text-sm text-text-secondary tabular-nums">
      <Info size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span>
        {missing === 1
          ? t`${part} de ${total} está sem "${fieldName}". O cartão mostra essa parte como "Não preenchido".`
          : t`${part} de ${total} estão sem "${fieldName}". O cartão mostra essa parte como "Não preenchido".`}
      </span>
    </p>
  );
}
