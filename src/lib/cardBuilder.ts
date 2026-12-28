/**
 * "Criar cartão" em 3 passos: que opções cada passo mostra e o que uma escolha faz com as seguintes. Puro.
 *
 * As combinações são as do servidor (`cardSplits`, `cardViews`); aqui só se tira o que não serve a esta conta ou a
 * esta pessoa. Opção que não serve não aparece.
 */
import {
  CARD_METRICS,
  cardNeedsTeamAccess,
  cardSplits,
  cardViews,
  isValidCardConfig,
  MAX_FIELD_KEY_LENGTH,
  MAX_STACKED_PARTS,
  type CardConfig,
  type CardMetric,
  type CardSplit,
  type CardView,
} from "../../convex/lib/widgetCatalog";

export interface FieldDef {
  key: string;
  name: string;
  type: string;
  entityType?: string;
  order?: number;
  options?: string[];
}

/** O servidor só divide por campo de seleção (uma opção por lead) do lead. */
export const selectFields = (defs: readonly FieldDef[]): FieldDef[] =>
  defs.filter((f) => f.type === "select" && f.entityType !== "contact").sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

export interface BuilderAccount {
  canSeeTeam: boolean;
  ai: boolean;
  /** Origens cadastradas. */
  sources: number;
  /** Campos da conta, de qualquer tipo: só os que o servidor sabe dividir viram opção. */
  fields: readonly FieldDef[];
}

/** O que já foi respondido. */
export interface CardChoice {
  metric?: CardMetric;
  splitBy?: CardSplit;
  fieldKey?: string;
  view?: CardView;
}

export interface SplitOption {
  splitBy: CardSplit;
  /** Só na divisão por campo. */
  field?: FieldDef;
}

/** Passo 1. O que o cartão já mede (`current`) continua à vista mesmo se a conta mudou. */
export function metricOptions({ ai }: BuilderAccount, current?: CardMetric): CardMetric[] {
  return CARD_METRICS.filter((metric) => metric !== "ai_help_requests" || ai || metric === current);
}

/** Passo 2. */
export function splitOptions(metric: CardMetric, account: BuilderAccount, current?: CardSplit): SplitOption[] {
  return cardSplits(metric).flatMap((splitBy): SplitOption[] => {
    if (cardNeedsTeamAccess({ splitBy }) && !account.canSeeTeam) return [];
    if (splitBy === "source" && account.sources === 0 && current !== "source") return [];
    if (splitBy !== "custom_field") return [{ splitBy }];
    return selectFields(account.fields)
      .filter(({ key }) => key.trim() !== "" && key.length <= MAX_FIELD_KEY_LENGTH)
      .map((field) => ({ splitBy, field }));
  });
}

export const isSameSplit = (option: SplitOption, choice: CardChoice): boolean =>
  option.splitBy === choice.splitBy && option.field?.key === choice.fieldKey;

/** Passo 3; a primeira é a sugestão. "Partes do total" só quando as partes (mais a vazia) cabem na barra única. */
export function viewOptions({ metric, splitBy, fieldKey, view: current }: CardChoice, account: BuilderAccount): CardView[] {
  if (!metric || !splitBy) return [];
  const named = splitBy === "source" ? account.sources : (account.fields.find((f) => f.key === fieldKey && f.entityType !== "contact")?.options?.length ?? Infinity);
  return cardViews(metric, splitBy).filter((view) => view !== "stacked" || view === current || named + 1 <= MAX_STACKED_PARTS);
}

/** Guarda a divisão e a forma de mostrar que ainda servem; o que não serve volta a ser pergunta. */
export function chooseMetric(choice: CardChoice, metric: CardMetric, account: BuilderAccount): CardChoice {
  const kept = splitOptions(metric, account).find((option) => isSameSplit(option, choice));
  return kept ? chooseSplit({ ...choice, metric }, kept, account) : { metric };
}

/** O passo 3 já vem respondido com a sugestão. */
export function chooseSplit({ metric, view }: CardChoice, { splitBy, field }: SplitOption, account: BuilderAccount): CardChoice {
  const next: CardChoice = { metric, splitBy, ...(field ? { fieldKey: field.key } : {}) };
  const views = viewOptions(next, account);
  return { ...next, view: view && views.includes(view) ? view : views[0] };
}

/** As escolhas de um cartão salvo. Divisão que não existe mais (campo apagado) volta a ser pergunta. */
export function choiceOf(config: Omit<CardChoice, "metric"> & { metric: CardMetric }, account: BuilderAccount): CardChoice {
  const { metric, splitBy, fieldKey, view } = config;
  const choice: CardChoice = { metric, splitBy, view, ...(fieldKey === undefined ? {} : { fieldKey }) };
  return splitOptions(metric, account, splitBy).some((option) => isSameSplit(option, choice)) ? choice : { metric };
}

/** A regra pronta, ou `null` enquanto falta responder. Nada que o servidor recuse sai daqui. */
export function configOf({ metric, splitBy, fieldKey, view }: CardChoice): CardConfig | null {
  const config = { metric, splitBy, view, period: "page", ...(fieldKey === undefined ? {} : { fieldKey }) };
  return isValidCardConfig(config) ? config : null;
}
