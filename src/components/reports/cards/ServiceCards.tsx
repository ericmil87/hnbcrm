/** Atendimento: conversas, IA e equipe, horários e departamentos. */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { api } from "../../../../convex/_generated/api";
import type { Doc } from "../../../../convex/_generated/dataModel";
import { hasPermission, resolvePermissions, type Permissions, type Role } from "../../../../convex/lib/permissions";
import { DEFAULT_BUSINESS_HOURS, type MetricKey } from "../../../../convex/lib/metricsCatalog";
import { regroupHoursToLocal, totalsByLocalDay, utcDaysForLocalRange } from "../../../../convex/lib/metricsRead";
import { capitalizeLabel } from "../../../../convex/lib/orgLabels";
import { CONTACT_KIND_LABELS } from "@/components/central/centralFormat";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardQuery } from "@/components/cards/CardDataProvider";
import type { CardProps } from "@/components/cards/registry";
import { BarList, CHART_COLORS, StackedBar, TimeBandHistogram } from "@/components/ui/charts";
import { formatLocale } from "@/i18n/formatLocale";
import type { CsvCell } from "@/lib/csv";
import { formatCount, formatDuration } from "@/lib/format";
import { heatLevel, offHoursCount, peakCell, weekHours, WEEK_ORDER } from "@/lib/reportHours";
import { measurementOf } from "@/lib/reportCompare";
import { countOfText, percentText, ratioText } from "@/lib/reportNumbers";
import { daysOfRange, previousRange, type DayRange } from "@/lib/reportPeriod";
import { cn } from "@/lib/utils";
import { useReportsPage } from "../reportsContext";
import {
  rollupBlocked,
  useAccount,
  useCentral,
  useCentralPair,
  useLeadSplit,
  useReplyBands,
  useRollupMeasure,
  wanted,
  type Account,
  type Block,
} from "./data";
import { bandLabel } from "./labels";
import { centralDefinition } from "./sourceCopy";
import { cutText, NumberCard, ReportCard, ReportTable, tableSheet, type ReportTableProps } from "./parts";

// ── Conversas ───────────────────────────────────────────────────────────────

export function ConversationsCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const { current, previous, point, truncated, previousCut, reads: central, block } = useCentralPair(props);
  const count = current?.totals.conversations ?? 0;
  return (
    <NumberCard
      card={props}
      account={account}
      measure={{ reads: [...reads, ...central], block, truncated, previousCut, daily: current?.daily.map((d) => d.conversations) }}
      value={formatCount(count)}
      comparison={{ current: count, previous: previous?.totals.conversations, point }}
      truncatedText={cutText.central()}
    />
  );
}

export function OpenConversationsCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const { current, reads: central, block } = useCentralPair(props, { compare: false });
  return (
    <NumberCard
      card={props}
      account={account}
      measure={{ reads: [...reads, ...central], block, truncated: !!current?.truncated }}
      value={formatCount(current?.totals.openNow ?? 0)}
      note={t`em andamento agora`}
      truncatedText={cutText.central()}
    />
  );
}

export function ContactKindsCard(props: CardProps) {
  const { current, reads, block } = useCentralPair(props, { compare: false });
  const total = current?.totals.conversations ?? 0;
  const contacts = capitalizeLabel(props.labels.contact.many);
  const kinds = (current?.contactKinds ?? []).map((k) => ({
    key: k.kind,
    // "Leads (possível reserva)" era texto de hotel: aqui vale a palavra da conta.
    label: k.kind === "lead" ? contacts : (CONTACT_KIND_LABELS[k.kind] ?? k.kind),
    value: k.count,
  }));
  const others = formatCount(kinds.filter((k) => k.key !== "lead").reduce((sum, k) => sum + k.value, 0));
  const totalText = formatCount(total);
  const contactsText = props.labels.contact.many;
  return (
    <ReportCard
      card={props}
      subtitle={t`${others} de ${totalText} conversas não eram de ${contactsText}`}
      reads={reads}
      block={block}
      empty={total === 0}
      truncated={current?.truncated}
      truncatedText={cutText.central()}
      rows={[[t`Tipo de contato`, t`Conversas`], ...kinds.map((k): CsvCell[] => [k.label, k.value])]}
    >
      <BarList
        items={kinds.map((k) => ({
          ...k,
          hint: percentText(k.value, total) ?? undefined,
          barColor: k.key === "lead" ? CHART_COLORS.primary : CHART_COLORS.context,
        }))}
        formatValue={formatCount}
        ariaLabel={cardCopy(props.widgetId, props.labels).title}
      />
    </ReportCard>
  );
}

export function WaitingTimeCard(props: CardProps) {
  const { account, reads: accountReads } = useAccount(props);
  const { current, reads, block, truncated, measuredSince } = useReplyBands(props, account);
  const total = current?.total.count ?? 0;
  const totalText = formatCount(total);
  const bands = (current?.groups ?? []).map((g) => ({ key: g.key, label: bandLabel(g.key), value: g.count }));
  return (
    <ReportCard
      card={props}
      subtitle={total === 1 ? t`${totalText} resposta no período` : t`${totalText} respostas no período`}
      reads={[...accountReads, ...reads]}
      block={block}
      measuredSince={measuredSince}
      empty={total === 0}
      truncated={truncated}
      truncatedText={cutText.counters()}
      rows={[[t`Tempo de espera`, t`Respostas`], ...bands.map((b): CsvCell[] => [b.label, b.value])]}
    >
      <TimeBandHistogram bands={bands} ariaLabel={cardCopy(props.widgetId, props.labels).title} />
    </ReportCard>
  );
}

// ── IA e equipe ─────────────────────────────────────────────────────────────

/** Contadores diários da conta num período local, com o aviso de coleta desligada. */
function useCounters(
  card: CardProps,
  account: Account | undefined,
  metrics: MetricKey[],
  range: DayRange,
  { when = true, compares = false }: { when?: boolean; compares?: boolean } = {}
) {
  const blocked = rollupBlocked(card.filters);
  const days = account ? utcDaysForLocalRange(range.from, range.to, account.timeZone) : [];
  const read = when && !blocked && days.length > 0;
  const series = useCardQuery(
    api.metrics.getSeries,
    read ? { organizationId: card.organizationId, metrics, fromDay: days[0], toDay: days[days.length - 1] } : "skip"
  );
  // `getSeries` não diz se a coleta está ligada; a divisão de mensagens diz.
  const probe = useLeadSplit(card, "inbound_messages", "total", { when: !blocked });
  const collected = probe.data ? probe.data.measured : undefined;
  const measurement = measurementOf(
    series.data ? { measured: collected, measuredSince: (series.data as { measuredSince?: string | null }).measuredSince } : { measured: collected },
    card.period,
    compares
  );
  const block: Block | undefined = blocked ? "filter" : measurement.gap;
  const inRange = new Set(daysOfRange(range));
  const rowsOf = (metric: MetricKey) => (series.data?.rows ?? []).filter((r) => r.metric === metric);
  return {
    block,
    reads: blocked ? [] : [...wanted(when, series), probe],
    truncated: !!series.data?.truncated,
    measurement,
    rowsOf,
    inRange,
    count: (metric: MetricKey) =>
      Object.entries(totalsByLocalDay(rowsOf(metric), account?.timeZone ?? "UTC")).reduce((sum, [day, n]) => (inRange.has(day) ? sum + n : sum), 0),
  };
}

const CONVERSATION_METRICS: MetricKey[] = ["conv_active", "conv_ai", "conv_human", "conv_both"];

function useWhoAnswered(card: CardProps, wantsPrevious: boolean) {
  const { compare } = useReportsPage();
  const { account, reads } = useAccount(card);
  const now = useCounters(card, account, CONVERSATION_METRICS, card.period, { compares: compare && wantsPrevious });
  const before = useCounters(card, account, CONVERSATION_METRICS, previousRange(card.period), { when: compare && wantsPrevious });
  const parts = (c: typeof now) => {
    const both = c.count("conv_both");
    const ai = Math.max(0, c.count("conv_ai") - both);
    const human = Math.max(0, c.count("conv_human") - both);
    // O período começa no fuso da conta e o contador é por hora: a soma das partes manda se passar do total.
    const active = Math.max(c.count("conv_active"), ai + human + both);
    return { ai, human, both, active, unanswered: active - ai - human - both };
  };
  const earlier = parts(before);
  const compares = compare && wantsPrevious;
  const previousCut = compares && before.truncated;
  // Sem a data do servidor, zero conversas antes pode ser só "ainda não medido": não compara.
  const measured = now.measurement.known ? now.measurement.previousMeasured : earlier.active > 0;
  return {
    account,
    reads: [...reads, ...now.reads, ...(compares ? before.reads : [])],
    block: now.block,
    measuredSince: now.measurement.measuredSince,
    truncated: now.truncated,
    previousCut,
    current: parts(now),
    previous: compares && !now.truncated && !previousCut && measured ? earlier : undefined,
  };
}

export function AiOnlyCard(props: CardProps) {
  const { account, reads, block, truncated, previousCut, measuredSince, current, previous } = useWhoAnswered(props, true);
  const percent = percentText(current.ai, current.active);
  const total = formatCount(current.active);
  return (
    <NumberCard
      card={props}
      account={account}
      measure={{ reads, block, truncated, previousCut, measuredSince }}
      value={formatCount(current.ai)}
      comparison={{ current: current.ai, previous: previous?.ai, point: account?.running ? "whole" : "closed" }}
      note={percent ? t`${percent} de ${total} conversas, contadas por dia` : t`de ${total} conversas, contadas por dia`}
      empty={current.active === 0}
      truncatedText={cutText.counters()}
    />
  );
}

export function AiTeamSplitCard(props: CardProps) {
  const { reads, block, truncated, measuredSince, current } = useWhoAnswered(props, false);
  const total = formatCount(current.active);
  const unanswered = formatCount(current.unanswered);
  const segments = [
    { key: "ai", label: t`Só a IA`, value: current.ai, tone: "primary" as const },
    { key: "both", label: t`IA e equipe`, value: current.both, tone: "soft" as const },
    { key: "human", label: t`Só a equipe`, value: current.human, tone: "muted" as const },
  ];
  return (
    <ReportCard
      card={props}
      subtitle={t`${total} conversas com mensagem do cliente, contadas por dia`}
      reads={reads}
      block={block}
      empty={current.active === 0}
      measuredSince={measuredSince}
      truncated={truncated}
      truncatedText={cutText.counters()}
      rows={[
        [t`Quem respondeu`, t`Conversas`],
        ...segments.map((s): CsvCell[] => [s.label, s.value]),
        [t`Sem resposta no mesmo dia`, current.unanswered],
      ]}
    >
      <StackedBar segments={segments} ariaLabel={cardCopy(props.widgetId, props.labels).title} />
      {current.unanswered > 0 && (
        <p className="mt-3 text-xs text-text-muted tabular-nums">
          {current.unanswered === 1 ? (
            <Trans>{unanswered} ficou sem resposta no mesmo dia.</Trans>
          ) : (
            <Trans>{unanswered} ficaram sem resposta no mesmo dia.</Trans>
          )}
        </p>
      )}
    </ReportCard>
  );
}

export function AiHelpRequestsCard(props: CardProps) {
  const { account, reads } = useAccount(props);
  const { filters } = props;
  const measure = useRollupMeasure(props, account, "ai_help_requests");
  const onlyUnit = !!filters.unitId && !filters.boardId && !filters.memberId && !filters.sourceId;
  const central = useCentral(props, { when: onlyUnit });
  if (onlyUnit) {
    return (
      <NumberCard
        card={props}
        account={account}
        definition={centralDefinition("ai_help_requests", props.labels)}
        measure={{ reads: [...reads, central], truncated: !!central.data?.truncated }}
        value={formatCount(central.data?.totals.handoffs ?? 0)}
        note={t`nesta unidade, contando também os pedidos feitos por pessoas`}
        truncatedText={cutText.central()}
      />
    );
  }
  const count = measure.current?.count ?? 0;
  return (
    <NumberCard
      card={props}
      account={account}
      measure={{ ...measure, reads: [...reads, ...measure.reads], daily: measure.daily.map((d) => d.count) }}
      value={formatCount(count)}
      // Sem a data do servidor, zero antes pode ser só "ainda não medido": não compara.
      comparison={measure.known || measure.previous?.count ? { current: count, previous: measure.previous?.count, point: measure.point } : undefined}
      truncatedText={cutText.counters()}
    />
  );
}

// ── Horários ────────────────────────────────────────────────────────────────

const INBOUND: MetricKey[] = ["messages_in"];

function useInboundHours(card: CardProps) {
  const { account, reads } = useAccount(card);
  const counters = useCounters(card, account, INBOUND, card.period);
  // Dia sem medição não tem linha nenhuma: não entra como zero na conta da semana.
  const byDay = regroupHoursToLocal(counters.rowsOf("messages_in"), account?.timeZone ?? "UTC");
  for (const day of Object.keys(byDay)) if (!counters.inRange.has(day)) delete byDay[day];
  return { ...counters, reads: [...reads, ...counters.reads], measuredSince: counters.measurement.measuredSince, byDay };
}

/** Nome do dia da semana (0 = domingo). 4/1/2026 foi um domingo. */
const weekdayName = (weekday: number, style: "short" | "long") =>
  new Date(Date.UTC(2026, 0, 4 + weekday, 12)).toLocaleDateString(formatLocale(), { weekday: style, timeZone: "UTC" });

const HEAT_CLASS = ["bg-surface-sunken", "bg-brand-500/20", "bg-brand-500/45", "bg-brand-500/70", "bg-brand-500"] as const;

export function PeakHoursCard(props: CardProps) {
  const { byDay, reads, block, truncated, measuredSince } = useInboundHours(props);
  const week = weekHours(byDay);
  const peak = peakCell(week);
  const day = peak ? weekdayName(peak.weekday, "long") : "";
  const from = peak?.hour ?? 0;
  const to = from + 1;
  const count = formatCount(peak?.count ?? 0);
  const summary = t`Pico: ${day}, das ${from}h às ${to}h, com ${count} mensagens no período`;
  const max = peak?.count ?? 0;
  return (
    <ReportCard
      card={props}
      reads={reads}
      block={block}
      measuredSince={measuredSince}
      empty={!peak}
      truncated={truncated}
      truncatedText={cutText.counters()}
      rows={[
        [t`Dia da semana`, ...Array.from({ length: 24 }, (_, h) => t`${h}h`)],
        ...WEEK_ORDER.map((weekday): CsvCell[] => [weekdayName(weekday, "long"), ...week[weekday]]),
      ]}
    >
      <p className="mb-3 text-sm text-text-primary tabular-nums">{summary}</p>
      <div role="img" aria-label={summary}>
        {WEEK_ORDER.map((weekday) => (
          <div key={weekday} className="mb-0.5 flex items-center gap-2">
            <span className="w-9 shrink-0 text-xs text-text-muted">{weekdayName(weekday, "short")}</span>
            <div className="grid min-w-0 flex-1 grid-cols-[repeat(24,minmax(0,1fr))] gap-px">
              {week[weekday].map((n, hour) => (
                <span
                  key={hour}
                  title={t`${hour}h: ${n}`}
                  className={cn("h-5 rounded-sm", HEAT_CLASS[heatLevel(n, max)])}
                />
              ))}
            </div>
          </div>
        ))}
        <div className="flex gap-2 text-micro text-text-muted tabular-nums">
          <span className="w-9 shrink-0" />
          <div className="grid min-w-0 flex-1 grid-cols-4">
            {[0, 6, 12, 18].map((h) => (
              <span key={h}>{t`${h}h`}</span>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-1.5 text-xs text-text-muted" aria-hidden="true">
        <Trans>menos</Trans>
        {HEAT_CLASS.map((tone) => (
          <span key={tone} className={cn("h-3 w-4 rounded-sm", tone)} />
        ))}
        <Trans>mais mensagens</Trans>
      </div>
    </ReportCard>
  );
}

export function OffHoursCard(props: CardProps) {
  const { byDay, reads, block, truncated, measuredSince } = useInboundHours(props);
  const { off, total } = offHoursCount(byDay, DEFAULT_BUSINESS_HOURS);
  const of = countOfText(off, total);
  const percent = percentText(off, total);
  const segments = [
    { key: "off", label: t`Fora do horário`, value: off, tone: "primary" as const },
    { key: "in", label: t`No horário`, value: total - off, tone: "muted" as const },
  ];
  return (
    <ReportCard
      card={props}
      reads={reads}
      block={block}
      measuredSince={measuredSince}
      empty={total === 0}
      truncated={truncated}
      truncatedText={cutText.counters()}
      rows={[[t`Mensagens recebidas`, t`Quantidade`], ...segments.map((s): CsvCell[] => [s.label, s.value])]}
    >
      <p className="mb-3 text-sm text-text-primary tabular-nums">
        {percent ? <Trans>{of} mensagens chegaram fora do horário ({percent}).</Trans> : <Trans>{of} mensagens chegaram fora do horário.</Trans>}
      </p>
      <StackedBar segments={segments} ariaLabel={cardCopy(props.widgetId, props.labels).title} />
    </ReportCard>
  );
}

// ── Departamento e agenda ───────────────────────────────────────────────────

type DepartmentRow = NonNullable<ReturnType<typeof useCentral>["data"]>["byDepartment"][number];
/** A contagem do servidor para aqui. */
const OPEN_CAP = 500;

export function ByDepartmentCard(props: CardProps) {
  const { current, reads, block } = useCentralPair(props, { compare: false });
  const rows = [...(current?.byDepartment ?? [])].sort((a, b) => b.conversations - a.conversations);
  const transfers = current?.totals.transfers ?? 0;
  const transfersText = formatCount(transfers);
  const table: Pick<ReportTableProps<DepartmentRow>, "rows" | "name" | "columns"> = {
    rows,
    name: { header: t`Departamento`, text: (r) => r.name, color: (r) => r.color },
    columns: [
      { key: "conversations", header: t`Conversas`, text: (r) => formatCount(r.conversations), sortValue: (r) => r.conversations, cell: (r) => r.conversations },
      {
        key: "open",
        header: t`Abertas agora`,
        text: (r) => (r.open >= OPEN_CAP ? `${formatCount(OPEN_CAP)}+` : formatCount(r.open)),
        sortValue: (r) => r.open,
        cell: (r) => r.open,
      },
      { key: "transfersIn", header: t`Transferências recebidas`, text: (r) => formatCount(r.transfersIn), sortValue: (r) => r.transfersIn, cell: (r) => r.transfersIn },
      { key: "first", header: t`Primeira resposta, em média`, text: (r) => formatDuration(r.avgFirstResponseSec), sortValue: (r) => r.avgFirstResponseSec },
    ],
  };
  return (
    <ReportCard
      card={props}
      subtitle={transfers === 1 ? t`${transfersText} transferência entre departamentos no período` : t`${transfersText} transferências entre departamentos no período`}
      reads={reads}
      block={block}
      empty={rows.length === 0}
      emptyText={t`Nenhum departamento cadastrado. Crie os departamentos em Configurações, Unidades e departamentos.`}
      truncated={current?.truncated}
      truncatedText={cutText.central()}
      rows={tableSheet(table)}
    >
      <ReportTable
        {...table}
        caption={cardCopy(props.widgetId, props.labels).title}
        rowKey={(r) => r.departmentId}
        initialSort={{ key: "conversations", dir: "desc" }}
      />
    </ReportCard>
  );
}

const PAGE = 100;
type AppointmentStatus = Doc<"schedAppointments">["status"];

/** Até 3 páginas de 100 horários num status; acima disso, a contagem é parcial. */
function useAppointmentCount(card: CardProps, status: AppointmentStatus, when: boolean) {
  const args = { organizationId: card.organizationId, fromLocalDate: card.period.from, toLocalDate: card.period.to, status, limit: PAGE };
  const first = useCardQuery(api.scheduling.listAgendaAppointments, when ? args : "skip");
  const afterFirst = first.data?.next;
  const second = useCardQuery(api.scheduling.listAgendaAppointments, when && afterFirst ? { ...args, after: afterFirst } : "skip");
  const afterSecond = second.data?.next;
  const third = useCardQuery(api.scheduling.listAgendaAppointments, when && afterSecond ? { ...args, after: afterSecond } : "skip");
  const pages = [first, ...wanted(!!afterFirst, second), ...wanted(!!afterSecond, third)];
  const sizeOf = (page: typeof first) => page.data?.appointments.length ?? 0;
  return {
    /** O servidor responde assim a quem não vê a Agenda (e à conta sem o agendamento, que nem monta o cartão). */
    off: first.data?.enabled === false,
    reads: when ? (pages as typeof first[]) : [],
    count: sizeOf(first) + (afterFirst ? sizeOf(second) : 0) + (afterSecond ? sizeOf(third) : 0),
    truncated: !!(afterSecond && third.data?.next),
  };
}

export function AttendanceCard(props: CardProps) {
  const blocked = rollupBlocked(props.filters);
  const completed = useAppointmentCount(props, "completed", !blocked);
  const checkedIn = useAppointmentCount(props, "checked_in", !blocked);
  const noShow = useAppointmentCount(props, "no_show", !blocked);
  const cancelled = useAppointmentCount(props, "cancelled", !blocked);
  const all = [completed, checkedIn, noShow, cancelled];
  // Já assinada pelo app inteiro: não é leitura nova.
  const me = useCardQuery(api.teamMembers.getCurrentTeamMember, { organizationId: props.organizationId });
  const member = me.data as { role: Role; permissions?: Permissions } | null | undefined;
  const ownOnly = !!member && !hasPermission(resolvePermissions(member.role, member.permissions), "agenda", "view_all");
  const came = completed.count + checkedIn.count;
  const expected = came + noShow.count;
  const share = ratioText(came, expected);
  const segments = [
    { key: "came", label: t`Compareceram`, value: came, tone: "primary" as const },
    { key: "missed", label: t`Faltaram`, value: noShow.count, tone: "error" as const },
    { key: "cancelled", label: t`Cancelados`, value: cancelled.count, tone: "muted" as const },
  ];
  return (
    <ReportCard
      card={props}
      reads={blocked ? [] : [me, ...all.flatMap((s) => s.reads)]}
      forbidden={all.some((s) => s.off)}
      block={blocked ? "filter" : undefined}
      notes={ownOnly ? [t`Só os seus horários: a sua permissão na Agenda não mostra os da equipe.`] : undefined}
      empty={segments.every((s) => s.value === 0)}
      emptyText={t`Nenhum horário marcado como compareceu, faltou ou cancelado neste período. Marque na Agenda e o cartão se preenche.`}
      truncated={all.some((s) => s.truncated)}
      truncatedText={t`Há horários demais neste período: a contagem é parcial. Escolha um período menor.`}
      rows={[[t`Situação`, t`Horários`], ...segments.map((s): CsvCell[] => [s.label, s.value])]}
    >
      {expected > 0 && (
        <p className="mb-3 text-sm text-text-primary tabular-nums">
          <Trans>{share} compareceram, sem contar os cancelados.</Trans>
        </p>
      )}
      <StackedBar segments={segments} ariaLabel={cardCopy(props.widgetId, props.labels).title} />
    </ReportCard>
  );
}

