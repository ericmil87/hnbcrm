import { useMemo } from "react";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { DayProgressChart, StatNumber } from "@/components/ui/charts";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { useNow } from "@/hooks/useNow";
import { formatLocale } from "@/i18n/formatLocale";
import { chartHours, cumulative, normalDay, normalDayRange, todayNumbers, type NormalDay, type TodayNumbers } from "@/lib/dashboardV2";
import { formatCount } from "@/lib/format";
import { api } from "../../../../../convex/_generated/api";
import type { MetricKey } from "../../../../../convex/lib/metricsCatalog";
import { localDayHour, utcDaysForLocalRange } from "../../../../../convex/lib/metricsRead";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { statusOf } from "../data";

/** Sem assinatura: `metricsDaily` muda a cada mensagem da conta. */
const REREAD_MS = 2 * 60_000;
const TODAY_METRICS: MetricKey[] = ["conv_active", "leads_created", "conv_ai", "leads_won"];
const NORMAL_METRICS: MetricKey[] = ["conv_active"];

export function TodaySoFarCard({ organizationId, labels }: CardProps) {
  const account = useOrgLabels(organizationId);
  const timeZone = account.isReady ? account.timeZone : undefined;
  const clock = useNow(); // vira o dia sozinho; não entra em leitura nenhuma além do dia
  const { now } = useCardData();
  const { day, hour } = localDayHour(clock, timeZone ?? "UTC");
  const minute = Math.floor((clock / 60_000) % 60);
  // A foto da equipe já lida pelo Painel diz se a conta tem a coleta ligada (sem ela, zero seria falso). Enquanto
  // ela não chega, espera; se falhar, quem diz é a série dos dias normais.
  const snapshot = useCardQuery(api.team.getTeamSnapshot, { organizationId, now });
  const photoFailed = snapshot.status === "error" || snapshot.data === null;
  const ready = timeZone !== undefined && (photoFailed || snapshot.data?.waitingMeasured === true);
  const today = useCardQuery(
    api.metrics.getToday,
    ready ? { organizationId, days: utcDaysForLocalRange(day, day, timeZone), metrics: TODAY_METRICS } : "skip",
    { everyMs: REREAD_MS },
  );
  const range = normalDayRange(day);
  const normalDays = timeZone === undefined ? [] : utcDaysForLocalRange(range.from, range.to, timeZone);
  const past = useCardQuery(
    api.metrics.getSeries,
    ready && normalDays.length > 0
      ? { organizationId, metrics: NORMAL_METRICS, fromDay: normalDays[0], toDay: normalDays[normalDays.length - 1] }
      : "skip",
  );
  const numbers = useMemo(
    () => (today.data && timeZone ? todayNumbers(today.data.rows, day, timeZone) : undefined),
    [today.data, day, timeZone],
  );
  // `null` = não medido; ausente = servidor que ainda não diz: vale o número.
  const measured = photoFailed ? past.data && past.data.measuredSince !== null : snapshot.data?.waitingMeasured;
  const status = measured === undefined || measured === null ? statusOf(photoFailed ? past : snapshot) : measured ? statusOf(today) : "ready";
  // A comparação é extra: sem ela (erro, poucos dias) o dia aparece sozinho.
  const normal =
    past.data && timeZone && !past.data.truncated ? normalDay(past.data.rows, { today: day, hour, minute, timeZone }) : null;
  return (
    <TodaySoFarView
      status={status}
      measured={measured !== false}
      numbers={numbers}
      normal={normal}
      gap={past.status === "error" ? "failed" : past.status === "loading" ? "loading" : past.data?.truncated ? "cut" : "few_days"}
      clock={{ day, hour, minute }}
      labels={labels}
      onRetry={() => [today, past, snapshot].filter((r) => r.status === "error").forEach((r) => r.retry())}
    />
  );
}

export type NormalGap = "few_days" | "loading" | "failed" | "cut";

export interface TodaySoFarViewProps {
  status: CardStatus;
  /** `false` = coleta desligada para a conta. */
  measured: boolean;
  numbers?: TodayNumbers;
  normal: NormalDay | null;
  /** Por que não há `normal`. */
  gap?: NormalGap;
  /** Dia (`AAAA-MM-DD`), hora e minuto no fuso da conta. */
  clock: { day: string; hour: number; minute: number };
  labels: ResolvedLabels;
  onRetry?: () => void;
}

function gapText(gap: NormalGap): string | null {
  switch (gap) {
    case "few_days":
      return t`A comparação com um dia normal aparece depois de algumas semanas de medição.`;
    case "failed":
      return t`Não foi possível comparar com um dia normal agora.`;
    case "cut":
      return t`Há mais registros do que dá para contar de uma vez: não dá para comparar com um dia normal.`;
    case "loading":
      return null;
  }
}

/** "terça-feira" no idioma da tela. Meio-dia UTC: nenhum fuso muda o dia. */
const weekdayName = (day: string) =>
  new Intl.DateTimeFormat(formatLocale(), { weekday: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

export function TodaySoFarView({ status, measured, numbers, normal, gap = "few_days", clock, labels, onRetry }: TodaySoFarViewProps) {
  const { title, definition } = cardCopy("today_so_far", labels);
  const contacts = labels.contact.many;
  const count = numbers ? formatCount(numbers.conversations) : "";
  const hourText = `${clock.hour}h`;
  const expected = normal ? formatCount(normal.expected) : "";
  const weekday = weekdayName(clock.day);
  const days = normal?.days ?? 0;
  const ai = numbers ? formatCount(numbers.aiConversations) : "";
  const window = numbers ? chartHours(numbers.hours, normal, clock.hour) : null;
  const sentence = normal
    ? t`${count} conversas até ${hourText}. Num dia normal (${weekday}), seriam cerca de ${expected}.`
    : t`${count} conversas até ${hourText}.`;
  return (
    <CardFrame
      title={title}
      definition={definition}
      status={status === "ready" && !measured ? "empty" : status}
      emptyText={t`O movimento do dia ainda não é medido nesta conta.`}
      onRetry={onRetry}
    >
      {numbers && window && (
        <div className="flex h-full flex-col gap-4">
          <div className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4">
            <StatNumber label={t`Conversas`} value={count} />
            <StatNumber
              label={capitalizeLabel(phraseByGender(labels.contact, { m: t`${contacts} novos`, f: t`${contacts} novas` }))}
              value={formatCount(numbers.leads)}
            />
            {numbers.aiConversations > 0 && <StatNumber label={t`Com resposta da IA`} value={t`${ai} de ${count}`} />}
            <StatNumber label={capitalizeLabel(labels.deal.many)} value={formatCount(numbers.closed)} />
          </div>
          {numbers.conversations === 0 && !normal ? (
            <p className="text-sm text-text-muted">
              <Trans>As conversas de hoje aparecem aqui assim que um cliente escrever.</Trans>
            </p>
          ) : (
            <div className="flex flex-1 flex-col">
              <p className="mb-2 text-xs text-text-secondary tabular-nums">{sentence}</p>
              <DayProgressChart
                today={cumulative(numbers.hours)}
                band={normal ? { low: normal.low, high: normal.high, label: t`Dia normal (${weekday}, últimas ${days} semanas)` } : undefined}
                from={window.from}
                to={window.to}
                nowHour={clock.hour}
                nowMinute={clock.minute}
                ariaLabel={sentence}
              />
              {!normal && gapText(gap) && <p className="mt-1 text-xs text-text-muted">{gapText(gap)}</p>}
            </div>
          )}
        </div>
      )}
    </CardFrame>
  );
}
