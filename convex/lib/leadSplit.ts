/**
 * Relatórios: agrupamento PURO (sem `ctx`) do cartão criado e dos cartões por origem, pessoa e campo
 * (`reports.getLeadSplit`). A soma dos grupos é sempre o total: o que não cabe num grupo conhecido vai para
 * "outros valores" ou "não preenchido", nunca some.
 */
import type { Doc, Id } from "../_generated/dataModel";
import { isBusinessLead } from "./contactRelation";
import { currencyKey } from "./memberMetrics";
import { HANDOFF_DIM_UNKNOWN, REPLY_TIME_BUCKETS, type ReplyTimeBucketKey } from "./metricsCatalog";
import { localDayHour, totalsByLocalDay } from "./metricsRead";
import { addLocalDays } from "./schedTime";
import {
  countsInReports,
  currencyTotals,
  describeKey,
  isImportedClosure,
  leadOwner,
  leadState,
  medianBucket,
  type CurrencyTotal,
  type PeriodRange,
} from "./teamPeriod";
import type { ChannelOwners } from "./teamCredit";
import type { SnapshotMember } from "./teamSnapshot";
import type { CardMetric, CardSplit } from "./widgetCatalog";

export type LeadMetric = Extract<CardMetric, "new_leads" | "sales" | "sales_value" | "sales_conversion" | "lost_leads">;
export type RollupMetric = Exclude<CardMetric, LeadMetric>;
const LEAD_METRICS: readonly CardMetric[] = ["new_leads", "sales", "sales_value", "sales_conversion", "lost_leads"];
export const isLeadMetric = (metric: CardMetric): metric is LeadMetric => LEAD_METRICS.includes(metric);
/** Lê os leads CRIADOS no período; as demais, os fechados. */
export const readsCreated = (metric: LeadMetric) => metric === "new_leads" || metric === "sales_conversion";

/**
 * O lead entra nesta medida? Importado não é "contato novo" (nem base da conversão), e o importado direto numa etapa
 * final não é venda nem perda do período. Arquivado sem fechamento e contato não comercial ficam fora de todas.
 */
export const countsForMetric = (
  lead: Doc<"leads">,
  metric: LeadMetric,
  { asOf, offBusiness }: { asOf: number | null; offBusiness: ReadonlySet<string> },
): boolean =>
  isBusinessLead(lead, offBusiness) &&
  countsInReports(lead, asOf) &&
  (readsCreated(metric) ? lead.importedAt === undefined : !isImportedClosure(lead));

export type SplitGroupKind =
  | "total"
  | "day"
  | "person"
  | "removed"
  | "shared"
  | "none"
  | "source"
  | "option"
  | "other"
  | "empty"
  | "band";
export type SplitGroup = {
  /** Dia, id, opção ou faixa; nos grupos sem identidade, o próprio `kind`. */
  key: string;
  kind: SplitGroupKind;
  /** Nome da pessoa, da origem ou da opção; `null` = texto da tela (inclusive origem ou pessoa excluída). */
  label: string | null;
  count: number;
  /** Só na conversão: de quantos. */
  base: number | null;
  /** Só em `sales_value`; uma entrada por moeda. */
  values: CurrencyTotal[];
};

export type SplitContext = {
  metric: LeadMetric;
  splitBy: CardSplit;
  range: PeriodRange;
  /** Só vale o que fechou até este instante; `null` = o estado de hoje. */
  asOf: number | null;
  timeZone: string;
  members: readonly SnapshotMember[];
  channelOwners: ChannelOwners;
  sources: ReadonlyMap<string, string>;
  field: { key: string; options: readonly string[] } | null;
};
type SplitLead = Doc<"leads">;
type GroupId = Pick<SplitGroup, "key" | "kind" | "label">;

export function matchesFilters(
  lead: SplitLead,
  filters: { boardId?: Id<"boards">; sourceId?: Id<"leadSources">; memberId?: Id<"teamMembers"> },
  people: Pick<SplitContext, "members" | "channelOwners">,
): boolean {
  return (
    (!filters.boardId || lead.boardId === filters.boardId) &&
    (!filters.sourceId || lead.sourceId === filters.sourceId) &&
    (!filters.memberId || leadOwner(lead, people) === filters.memberId)
  );
}

function fieldGroup(raw: unknown, options: readonly string[]): GroupId {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "") || (Array.isArray(raw) && raw.length === 0)) {
    return { key: "empty", kind: "empty", label: null };
  }
  const value = typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : null;
  const option = options.find((o) => o.trim() === value);
  return option === undefined ? { key: "other", kind: "other", label: null } : { key: `opt:${option}`, kind: "option", label: option };
}

function groupOf(lead: SplitLead, at: number, c: SplitContext): GroupId {
  switch (c.splitBy) {
    case "day": {
      const { day } = localDayHour(at, c.timeZone);
      return { key: day, kind: "day", label: null };
    }
    case "member": {
      const who = describeKey(leadOwner(lead, c), c.members);
      return { key: who.key, kind: who.kind === "device" ? "none" : who.kind, label: who.name };
    }
    case "source":
      return lead.sourceId
        ? { key: lead.sourceId, kind: "source", label: c.sources.get(lead.sourceId) ?? null }
        : { key: "empty", kind: "empty", label: null };
    case "custom_field":
      return fieldGroup(c.field ? lead.customFields[c.field.key] : undefined, c.field?.options ?? []);
    default:
      return { key: "total", kind: "total", label: null };
  }
}

export function daysOf(range: PeriodRange): string[] {
  return Array.from({ length: range.days }, (_, i) => addLocalDays(range.fromDay, i));
}

type Tally = GroupId & { count: number; base: number; values: Map<string, number> };

/** `leads` já filtrados. Total e grupos saem da mesma passada. */
export function splitLeads(leads: readonly SplitLead[], c: SplitContext): { total: SplitGroup; groups: SplitGroup[] } {
  const isConversion = c.metric === "sales_conversion";
  const wanted = c.metric === "lost_leads" ? "lost" : "won";
  const tally = (id: GroupId): Tally => ({ ...id, count: 0, base: 0, values: new Map() });
  const total = tally({ key: "total", kind: "total", label: null });
  const groups = new Map<string, Tally>();
  // Dia e opção aparecem mesmo zerados: buraco no gráfico pareceria falta de dado.
  if (c.splitBy === "day") for (const day of daysOf(c.range)) groups.set(day, tally({ key: day, kind: "day", label: null }));
  for (const option of (c.splitBy === "custom_field" && c.field?.options) || []) {
    const id = fieldGroup(option, c.field!.options);
    if (id.kind === "option") groups.set(id.key, tally(id));
  }
  for (const lead of leads) {
    const counts = c.metric === "new_leads" || leadState(lead, c.asOf) === wanted;
    if (!counts && !isConversion) continue;
    const id = groupOf(lead, readsCreated(c.metric) ? lead.createdAt : (lead.closedAt ?? 0), c);
    let group = groups.get(id.key);
    if (!group) groups.set(id.key, (group = tally(id)));
    for (const t of [total, group]) {
      t.base++;
      if (!counts) continue;
      t.count++;
      if (c.metric === "sales_value" && Number.isFinite(lead.value) && lead.value > 0) {
        const currency = currencyKey(lead.currency);
        t.values.set(currency, (t.values.get(currency) ?? 0) + lead.value);
      }
    }
  }
  const finish = (t: Tally): SplitGroup => ({
    key: t.key, kind: t.kind, label: t.label, count: t.count, base: isConversion ? t.base : null, values: currencyTotals(t.values),
  });
  const list = [...groups.values()].map(finish);
  // Dias na ordem do calendário e opções na do cadastro; pessoas e origens por nome. Sem identidade, no fim.
  const last = (g: SplitGroup) => (g.kind === "empty" ? 5 : g.kind === "other" ? 4 : g.kind === "none" ? 3 : g.kind === "shared" ? 2 : g.kind === "removed" ? 1 : 0);
  const byName = c.splitBy === "member" || c.splitBy === "source";
  list.sort((a, b) => last(a) - last(b) || (byName ? (a.label ?? "\uffff").localeCompare(b.label ?? "\uffff", "pt-BR") || (a.key < b.key ? -1 : 1) : 0));
  return { total: finish(total), groups: c.splitBy === "total" ? [] : list };
}

// ── Medidas que saem de `metricsDaily` ──────────────────────────────────────

/** Pedido de ajuda da IA: repasse que ela abriu. Fora os pedidos por pessoa e os sem origem gravada. */
export const isAiHelpDim = (dim: string) => dim !== "human" && dim !== HANDOFF_DIM_UNKNOWN;

type RollupRow = Pick<Doc<"metricsDaily">, "day" | "dim" | "hours">;
const plain = (key: string, kind: SplitGroupKind, count: number): SplitGroup => ({ key, kind, label: null, count, base: null, values: [] });

/** As linhas vêm em dias UTC; aqui valem só as horas dentro dos dias LOCAIS do período. */
export function splitRollup(
  rows: readonly RollupRow[],
  c: { metric: RollupMetric; splitBy: CardSplit; range: PeriodRange; timeZone: string },
): { total: SplitGroup; groups: SplitGroup[]; medianBucket: ReplyTimeBucketKey | null } {
  const days = daysOf(c.range);
  const perDay = (list: readonly RollupRow[]) => {
    const totals = totalsByLocalDay(list, c.timeZone);
    return days.map((day) => totals[day] ?? 0);
  };
  const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
  if (c.metric === "response_time") {
    const buckets = REPLY_TIME_BUCKETS.map((b) => sum(perDay(rows.filter((r) => r.dim.endsWith(`:${b.key}`)))));
    return {
      total: plain("total", "total", sum(buckets)),
      groups: REPLY_TIME_BUCKETS.map((b, i) => plain(b.key, "band", buckets[i])),
      medianBucket: medianBucket(buckets),
    };
  }
  const counts = perDay(c.metric === "ai_help_requests" ? rows.filter((r) => isAiHelpDim(r.dim)) : rows);
  return {
    total: plain("total", "total", sum(counts)),
    groups: c.splitBy === "day" ? days.map((day, i) => plain(day, "day", counts[i])) : [],
    medianBucket: null,
  };
}
