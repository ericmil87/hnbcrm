import { Fragment, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ChevronRight, History, Smartphone, Sparkles, UserX, type LucideIcon } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import type { CardSize } from "../../../convex/lib/widgetCatalog";
import { nobodyWaits, waitingUncut } from "@/components/dashboard/v2/data";
import { bucketTitle, openValueText, overdueText, rowHint, rowName } from "@/components/teamReport/copy";
import { SnapshotNotes, truncationNotes } from "@/components/teamReport/SnapshotNotes";
import { WaitedText } from "@/components/teamReport/WaitedText";
import { SnapshotStamp } from "@/components/teamReport/SnapshotStamp";
import { isForbidden, isRefusal } from "@/components/teamReport/useSnapshotNow";
import { Avatar } from "@/components/ui/Avatar";
import { Button, buttonClassName } from "@/components/ui/Button";
import { StageBar, WaitRuler } from "@/components/ui/charts";
import { useElementWidth } from "@/components/ui/charts/useElementWidth";
import { usePermissions } from "@/hooks/usePermissions";
import { convexErrorOr } from "@/lib/errors";
import { formatCount, formatMoneyShort } from "@/lib/format";
import { notMeasured } from "@/lib/notMeasured";
import { TAB_ROUTES } from "@/lib/routes";
import {
  firstFilledBucket,
  firstReplyMeasured,
  groupTeamRows,
  listLinkState,
  rowMatchesList,
  TEAM_VIEW_PARAM,
  type ListBucket,
  type SnapshotRow,
  type TeamMedian,
  type TeamSnapshot,
} from "@/lib/teamSnapshotView";
import { memberListPath, memberSheetPath, teamNumbersPath } from "@/lib/teamLinks";
import { cn } from "@/lib/utils";
import { cardCopy } from "./cardCopy";
import { useCardData, useCardQuery } from "./CardDataProvider";
import { CardFrame } from "./CardFrame";
import type { CardProps, CardStatus } from "./registry";

/** Abaixo desta largura de CONTEÚDO (não de janela) a tabela vira lista. */
const TABLE_MIN_WIDTH = 900;
const VISIBLE_PEOPLE = 6;
/** Conta com vários funis pode ter dezenas de etapas: a legenda não pode empurrar a equipe para baixo. */
const VISIBLE_STAGES = 8;

export function TeamNowCard({ organizationId, size, labels }: CardProps) {
  const { now, isRefreshing, refresh } = useCardData();
  const { data, status, error, retry } = useCardQuery(api.team.getTeamSnapshot, { organizationId, now });
  const { can } = usePermissions(organizationId);
  const { pathname } = useLocation();
  // Com uma pessoa só não há equipe para mostrar.
  if (data && data.activePeople < 2) return null;
  return (
    <TeamNowView
      snapshot={data}
      status={status === "error" ? (isForbidden(error) ? "forbidden" : "error") : status}
      refusal={isRefusal(error) ? convexErrorOr(error, t`Não foi possível carregar este cartão.`) : null}
      labels={labels}
      size={size}
      isRefreshing={isRefreshing}
      onRefresh={refresh}
      onRetry={retry}
      numbersHref={can("settings", "view") ? `${TAB_ROUTES.settings}?secao=channels` : undefined}
      // Na própria tela dos números a aba "No período" já está à vista.
      periodHref={pathname === teamNumbersPath ? undefined : `${teamNumbersPath}?${TEAM_VIEW_PARAM}=periodo`}
    />
  );
}

export interface TeamNowViewProps {
  snapshot: TeamSnapshot | undefined;
  status: Extract<CardStatus, "ready" | "loading" | "error" | "forbidden">;
  /** Frase do servidor quando ele recusou a leitura por outro motivo que não permissão. */
  refusal?: string | null;
  labels: ResolvedLabels;
  size: CardSize;
  isRefreshing: boolean;
  onRefresh: () => void;
  onRetry: () => void;
  /** Onde se definem os donos dos números; ausente = quem olha não pode abrir. */
  numbersHref?: string;
  /** A tabela da equipe no período; ausente = já se está lá. */
  periodHref?: string;
  /** Fixa o formato (testes); ausente = pela largura. */
  layout?: "table" | "list";
}

export function TeamNowView(props: TeamNowViewProps) {
  const { snapshot, status, labels, size, isRefreshing, onRefresh, onRetry, numbersHref, periodHref } = props;
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [showAll, setShowAll] = useState(false);
  const layout = props.layout ?? (size === "G" && width >= TABLE_MIN_WIDTH ? "table" : "list");
  const copy = cardCopy("team_now", labels);
  const empty = status === "ready" && snapshot?.rows.length === 0;

  return (
    <div ref={ref} className="h-full min-w-0">
      <CardFrame
        title={copy.title}
        subtitle={t`Quem tem cliente esperando há mais tempo aparece primeiro.`}
        definition={copy.definition}
        status={empty ? "empty" : status}
        emptyText={t`Ninguém da equipe tem atendimento em aberto agora.`}
        refusal={props.refusal}
        onRetry={onRetry}
      >
        {snapshot && (
          <TeamNowBody
            snapshot={snapshot}
            labels={labels}
            layout={layout}
            showAll={showAll}
            onToggleAll={() => setShowAll((all) => !all)}
            numbersHref={numbersHref}
            periodHref={periodHref}
            stamp={<SnapshotStamp takenAt={snapshot.now} isRefreshing={isRefreshing} onRefresh={onRefresh} />}
          />
        )}
      </CardFrame>
    </div>
  );
}

interface BodyProps {
  snapshot: TeamSnapshot;
  labels: ResolvedLabels;
  layout: "table" | "list";
  showAll: boolean;
  onToggleAll: () => void;
  numbersHref?: string;
  periodHref?: string;
  stamp: ReactNode;
}

function TeamNowBody({ snapshot, labels, layout, showAll, onToggleAll, numbersHref, periodHref, stamp }: BodyProps) {
  const { people, unowned, ai } = groupTeamRows(snapshot.rows);
  const shown = showAll ? people : people.slice(0, VISIBLE_PEOPLE);
  const groups: RowGroup[] = [
    { key: "people", title: null, rows: shown },
    { key: "unowned", title: t`Sem dono claro`, rows: unowned },
    { key: "ai", title: null, rows: ai },
  ].filter((g) => g.rows.length > 0);
  const total = formatCount(people.length);
  const notes = [
    ...(snapshot.waitingMeasured ? [t`O tempo de espera é corrido: conta noite e fim de semana.`] : []),
    ...truncationNotes(snapshot.truncated, labels, snapshot.totals.open),
  ];
  const Layout = layout === "table" ? TeamTable : TeamList;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <StageLegend stages={snapshot.stages} />
        {stamp}
      </div>
      <Layout groups={groups} snapshot={snapshot} labels={labels} />
      {people.length > VISIBLE_PEOPLE && (
        <div className="mt-2 flex justify-center">
          <Button variant="ghost" className="min-h-11" aria-expanded={showAll} onClick={onToggleAll}>
            {showAll ? t`Mostrar menos` : t`Ver a equipe toda (${total})`}
          </Button>
        </div>
      )}
      {periodHref && (
        <div className="mt-2 flex justify-center">
          <Link to={periodHref} className={buttonClassName("secondary", "md", "min-h-11")}>
            <Trans>Ver no período</Trans>
          </Link>
        </div>
      )}
      <div className="mt-3 space-y-1 text-xs text-text-muted">
        {unowned.some((r) => r.kind === "shared") && (
          <p>
            <Trans>Número compartilhado: com mais de um dono, não dá para saber de quem é o atendimento.</Trans>{" "}
            {numbersHref && (
              <Link to={numbersHref} className="font-semibold text-text-secondary underline underline-offset-2">
                <Trans>Ver donos dos números</Trans>
              </Link>
            )}
          </p>
        )}
        <SnapshotNotes notes={notes} className="space-y-1" />
      </div>
    </>
  );
}

function StageLegend({ stages }: { stages: TeamSnapshot["stages"] }) {
  const rest = stages.length - VISIBLE_STAGES;
  return (
    <ul aria-label={t`Etapas`} className="flex flex-wrap gap-x-3 gap-y-1 py-1 text-xs text-text-secondary">
      {stages.slice(0, VISIBLE_STAGES).map((s) => (
        <li key={s.stageId} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-sm" style={{ background: s.color }} />
          {s.name}
        </li>
      ))}
      {rest > 0 && <li className="text-text-muted">{rest === 1 ? t`e mais ${rest} etapa` : t`e mais ${rest} etapas`}</li>}
    </ul>
  );
}

// ── Peças das duas formas ───────────────────────────────────────────────────

interface RowGroup {
  key: string;
  title: string | null;
  rows: SnapshotRow[];
}
interface RowsProps {
  groups: RowGroup[];
  snapshot: TeamSnapshot;
  labels: ResolvedLabels;
}

const FOCUS = "rounded-field focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

const KIND_ICON: Partial<Record<SnapshotRow["kind"], LucideIcon>> = {
  none: UserX,
  removed: History,
  shared: Smartphone,
  ai: Sparkles,
};

function RowMark({ row, name }: { row: SnapshotRow; name: string }) {
  const Icon = KIND_ICON[row.kind];
  if (!Icon) return <Avatar name={name} size="sm" />;
  return (
    <span
      aria-hidden="true"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-dashed border-border-strong text-text-muted"
    >
      <Icon size={16} />
    </span>
  );
}

/** Pessoa (inclusive quem saiu) abre a ficha; linha sem pessoa abre a lista dela. */
function nameLink(row: SnapshotRow, { now, waitingMeasured }: TeamSnapshot): string {
  if (row.memberId) return memberSheetPath(row.memberId, { now });
  return memberListPath(row.key, { bucket: firstFilledBucket(row, waitingMeasured), now });
}

function rowStages(row: SnapshotRow, stages: TeamSnapshot["stages"]) {
  const counts = new Map(row.byStage.map((s) => [s.stageId, s.count]));
  return stages.map((s) => ({ key: s.stageId, label: s.name, value: counts.get(s.stageId) ?? 0, color: s.color }));
}

/** O número e a régua são um alvo só: abrem a lista de quem está esperando. */
function RulerLink({ row, name, snapshot }: { row: SnapshotRow; name: string; snapshot: TeamSnapshot }) {
  const { now } = snapshot;
  const { count, since } = row.waiting;
  const content = (
    <>
      <span className={cn("w-6 shrink-0 font-semibold tabular-nums", count === 0 && "font-normal text-text-muted")}>
        {formatCount(count)}
      </span>
      <WaitRuler className="flex-1" waitsMs={since.map((s) => now - s)} />
      {/* Largura fixa: as réguas ficam alinhadas entre as linhas. */}
      <WaitedText since={row.waiting.longestSince} now={now} className="w-28 shrink-0 whitespace-nowrap" />
    </>
  );
  const box = "flex min-h-11 items-center gap-2 text-sm text-text-primary";
  if (count === 0 || !rowMatchesList(row, "waiting", snapshot.truncated)) return <div className={box}>{content}</div>;
  return (
    <Link to={memberListPath(row.key, { bucket: "waiting", now })} state={listLinkState(snapshot)} className={cn(box, FOCUS, "hover:bg-surface-overlay")}>
      <span className="sr-only">
        <Trans>Esperando resposta, {name}:</Trans>
      </span>
      {content}
    </Link>
  );
}

function NotMeasured() {
  return (
    <span className="text-xs text-text-muted">
      {notMeasured()}
    </span>
  );
}

// ── Celular e cartão estreito ───────────────────────────────────────────────

function TeamList({ groups, snapshot, labels }: RowsProps) {
  const { median, waitingMeasured } = snapshot;
  const medianText = median && medianSentence(median, waitingMeasured, labels);
  return (
    <>
      {waitingMeasured && <RulerScale wide />}
      {groups.map((group) => (
        <Fragment key={group.key}>
          {group.title && <h3 className="mt-3 border-b border-border pb-1 text-xs text-text-muted">{group.title}</h3>}
          <ul className={cn("divide-y divide-border-subtle", group.key === "ai" && "border-t border-border")}>
            {group.rows.map((row) => (
              <TeamListRow key={row.key} row={row} snapshot={snapshot} labels={labels} />
            ))}
          </ul>
        </Fragment>
      ))}
      {medianText && (
        <p className="border-t border-border pt-3 text-xs text-text-secondary tabular-nums">
          <Trans>Mediana da equipe: {medianText}</Trans>
        </p>
      )}
    </>
  );
}

function medianSentence(median: TeamMedian, waitingMeasured: boolean, labels: ResolvedLabels): string {
  const open = formatCount(median.open);
  const waiting = formatCount(median.waiting);
  const stalled = formatCount(median.stalled);
  const noContact = formatCount(median.noContact);
  return [
    t`${open} em atendimento`,
    ...(waitingMeasured ? [t`${waiting} esperando`] : []),
    phraseByGender(labels.contact, { m: t`${stalled} parados`, f: t`${stalled} paradas` }),
    t`${noContact} sem contato`,
  ].join(", ");
}

/** Posição de "sem primeira mensagem" em `extras`. */
const FIRST_REPLY_EXTRA = 1;

function TeamListRow({ row, snapshot, labels }: { row: SnapshotRow; snapshot: TeamSnapshot; labels: ResolvedLabels }) {
  const name = rowName(row, labels);
  const open = formatCount(row.open);
  const summary = [rowHint(row.kind), t`${open} em atendimento`, openValueText(row.openValue)].filter(Boolean).join(" · ");
  // Texto, não alvo: no celular estes números abrem pela ficha (ou pela lista da linha sem pessoa).
  const extras: [number, string, string][] = [
    [snapshot.waitingMeasured ? row.waiting.olderThanWindow : 0, formatCount(row.waiting.olderThanWindow), t`esperando há mais de 48 h`],
    [row.noFirstReply, formatCount(row.noFirstReply), t`sem primeira mensagem`],
    [
      row.stalled,
      formatCount(row.stalled),
      row.stalled === 1
        ? phraseByGender(labels.contact, { m: t`parado`, f: t`parada` })
        : phraseByGender(labels.contact, { m: t`parados`, f: t`paradas` }),
    ],
    [row.noContact, formatCount(row.noContact), t`sem contato`],
    [row.overdueTasks, overdueText(row), row.overdueTasks === 1 ? t`tarefa atrasada` : t`tarefas atrasadas`],
  ];
  const firstMeasured = firstReplyMeasured(snapshot);
  const visible = extras.filter(([n], i) => n > 0 && (i !== FIRST_REPLY_EXTRA || firstMeasured));
  return (
    <li className="py-2.5">
      <Link to={nameLink(row, snapshot)} state={listLinkState(snapshot)} className={cn("flex min-h-11 items-center gap-3 hover:bg-surface-overlay", FOCUS)}>
        <RowMark row={row} name={name} />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-sm font-semibold text-text-primary">{name}</span>
          <span className="block text-xs text-text-secondary tabular-nums">{summary}</span>
        </span>
        <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-text-muted" />
      </Link>
      {!snapshot.waitingMeasured ? (
        <p className="py-1 text-xs text-text-muted">
          <Trans>Espera: não medido</Trans>
        </p>
      ) : row.waiting.count > 0 ? (
        <RulerLink row={row} name={name} snapshot={snapshot} />
      ) : (
        // As de mais de 48 h aparecem nos números abaixo; com a leitura cortada, zero não é "ninguém".
        nobodyWaits(row.waiting) &&
        waitingUncut(snapshot.truncated) && (
          <p className="py-1 text-xs text-text-muted">
            <Trans>Ninguém esperando resposta</Trans>
          </p>
        )
      )}
      {row.open > 0 && (
        <div className="py-1">
          <StageBar stages={rowStages(row, snapshot.stages)} label={t`Em atendimento por etapa`} />
        </div>
      )}
      {!firstMeasured && (
        <p className="pt-1 text-xs text-text-muted">
          <Trans>Sem primeira mensagem: não medido</Trans>
        </p>
      )}
      {visible.length > 0 && (
        <ul className="flex flex-wrap gap-x-3 pt-1 text-xs text-text-secondary">
          {visible.map(([, value, text]) => (
            <li key={text}>
              <b className="font-semibold text-text-primary tabular-nums">{value}</b> {text}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

// ── Computador ──────────────────────────────────────────────────────────────

const NUMBER_CELL = "px-1.5 text-right tabular-nums";

function TeamTable({ groups, snapshot, labels }: RowsProps) {
  const { median, now, stages, waitingMeasured, truncated } = snapshot;
  // Ninguém anota valor: a coluna só ocuparia espaço.
  const showValue = snapshot.totals.openValue.length > 0;
  const columns = showValue ? 9 : 8;
  const stalled = phraseByGender(labels.contact, { m: t`Parados`, f: t`Paradas` });
  const numbers: { bucket: ListBucket; title: string; of: (r: SnapshotRow) => number; text?: (r: SnapshotRow) => string; median?: number; measured?: boolean }[] = [
    { bucket: "no_first_reply", title: t`Sem 1ª mensagem`, of: (r) => r.noFirstReply, median: median?.noFirstReply, measured: firstReplyMeasured(snapshot) },
    { bucket: "stalled", title: stalled, of: (r) => r.stalled, median: median?.stalled },
    { bucket: "no_contact", title: t`Sem contato`, of: (r) => r.noContact, median: median?.noContact },
    { bucket: "tasks", title: t`Tarefas atrasadas`, of: (r) => r.overdueTasks, text: overdueText, median: median?.overdueTasks },
  ];
  return (
    <table className="w-full border-collapse text-sm text-text-primary">
      <thead>
        <tr className="border-b border-border align-bottom text-xs text-text-secondary [&>th]:pb-2 [&>th]:font-medium">
          <th scope="col" className="text-left">{capitalizeLabel(labels.member.one)}</th>
          <th scope="col" className="px-2 text-left">{t`Em atendimento, por etapa`}</th>
          {showValue && <th scope="col" className="px-2 text-right">{t`Valor em aberto`}</th>}
          <th scope="col" className="px-2 text-left">
            {t`Esperando resposta`}
            {waitingMeasured && <RulerScale />}
          </th>
          {numbers.map((n) => (
            <th key={n.bucket} scope="col" className="px-1.5 text-right">{n.title}</th>
          ))}
          <th className="w-7">
            <span className="sr-only">{t`Abrir`}</span>
          </th>
        </tr>
      </thead>
      {groups.map((group) => (
        <tbody key={group.key} className={cn(group.key === "ai" && "border-t border-border")}>
          {group.title && (
            <tr className="border-b border-border">
              <th scope="colgroup" colSpan={columns} className="pb-1 pt-4 text-left text-xs font-medium text-text-muted">
                {group.title}
              </th>
            </tr>
          )}
          {group.rows.map((row) => {
            const name = rowName(row, labels);
            const hint = rowHint(row.kind);
            const link = nameLink(row, snapshot);
            const old = waitingMeasured ? row.waiting.olderThanWindow : 0;
            return (
              <tr key={row.key} className="border-b border-border-subtle">
                <th scope="row" className="py-1.5 pr-2 text-left font-normal">
                  <Link to={link} state={listLinkState(snapshot)} className={cn("flex min-h-11 items-center gap-2.5 hover:underline", FOCUS)}>
                    <RowMark row={row} name={name} />
                    <span className="min-w-0">
                      <span className="block break-words font-semibold">{name}</span>
                      {hint && <span className="block text-xs text-text-secondary">{hint}</span>}
                    </span>
                  </Link>
                </th>
                <td className="px-2">
                  <div className="flex items-center gap-2.5">
                    <NumberLink
                      row={row}
                      snapshot={snapshot}
                      bucket="open"
                      value={row.open}
                      label={`${name}, ${bucketTitle("open", labels)}`}
                      className="w-9 font-semibold"
                    />
                    <div className="w-16 2xl:w-32">
                      {row.open > 0 && <StageBar stages={rowStages(row, stages)} label={t`Em atendimento por etapa`} />}
                    </div>
                  </div>
                </td>
                {showValue && (
                  <td className={cn(NUMBER_CELL, "whitespace-nowrap text-text-secondary")}>
                    {row.openValue.map((v) => (
                      <span key={v.currency} className="block">{formatMoneyShort(v.total, v.currency)}</span>
                    ))}
                  </td>
                )}
                <td className="px-2">
                  {waitingMeasured ? <RulerLink row={row} name={name} snapshot={snapshot} /> : <NotMeasured />}
                  {old > 0 &&
                    (rowMatchesList(row, "waiting_old", truncated) ? (
                      <Link
                        to={memberListPath(row.key, { bucket: "waiting_old", now })}
                        state={listLinkState(snapshot)}
                        className={cn("flex min-h-11 items-center text-xs text-text-secondary hover:underline", FOCUS)}
                      >
                        <Trans>mais {old} há mais de 48 h</Trans>
                      </Link>
                    ) : (
                      <span className="flex min-h-11 items-center text-xs text-text-secondary">
                        <Trans>mais {old} há mais de 48 h</Trans>
                      </span>
                    ))}
                </td>
                {numbers.map((n) => (
                  <td key={n.bucket} className={NUMBER_CELL}>
                    {n.measured === false ? (
                      <NotMeasured />
                    ) : (
                      <NumberLink
                        row={row}
                        snapshot={snapshot}
                        bucket={n.bucket}
                        value={n.of(row)}
                        text={n.text?.(row)}
                        label={`${name}, ${n.title}`}
                      />
                    )}
                  </td>
                ))}
                <td>
                  <Link to={link} state={listLinkState(snapshot)} aria-hidden="true" tabIndex={-1} className="flex h-11 items-center justify-end text-text-muted">
                    <ChevronRight size={18} />
                  </Link>
                </td>
              </tr>
            );
          })}
        </tbody>
      ))}
      {median && (
        <tfoot className="text-xs text-text-secondary tabular-nums">
          <tr>
            <th scope="row" className="py-3 text-left font-normal">{t`Mediana da equipe`}</th>
            <td className="px-2">
              <span className="inline-block w-9 text-right">{formatCount(median.open)}</span>
            </td>
            {showValue && <td />}
            <td className="px-2">{waitingMeasured && formatCount(median.waiting)}</td>
            {numbers.map((n) => (
              <td key={n.bucket} className={NUMBER_CELL}>{n.measured !== false && formatCount(n.median ?? 0)}</td>
            ))}
            <td />
          </tr>
        </tfoot>
      )}
    </table>
  );
}

/** Marcas da régua, alinhadas à régua das linhas (número à esquerda, tempo à direita). */
function RulerScale({ wide = false }: { wide?: boolean }) {
  return (
    <span aria-hidden="true" className="flex gap-2 text-micro font-normal text-text-muted">
      <span className="w-6 shrink-0" />
      <span className="relative h-4 flex-1">
        {wide && <span className="absolute left-1/4 -translate-x-1/2 whitespace-nowrap">{t`5 min`}</span>}
        <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{t`30 min`}</span>
        <span className="absolute left-3/4 -translate-x-1/2 whitespace-nowrap">{t`2 h`}</span>
      </span>
      <span className="w-28 shrink-0" />
    </span>
  );
}

function NumberLink({
  row,
  snapshot,
  bucket,
  value,
  text = formatCount(value),
  label,
  className,
}: {
  row: SnapshotRow;
  snapshot: TeamSnapshot;
  bucket: ListBucket;
  value: number;
  text?: string;
  label: string;
  className?: string;
}) {
  const box = cn("flex min-h-11 items-center justify-end", className);
  if (value === 0) return <span className={cn(box, "font-normal text-text-muted")}>{text}</span>;
  if (!rowMatchesList(row, bucket, snapshot.truncated)) return <span className={box}>{text}</span>;
  return (
    <Link
      to={memberListPath(row.key, { bucket, now: snapshot.now })}
      state={listLinkState(snapshot)}
      aria-label={`${label}: ${text}`}
      className={cn(box, FOCUS, "hover:underline")}
    >
      {text}
    </Link>
  );
}
