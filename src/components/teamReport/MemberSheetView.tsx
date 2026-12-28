import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ChevronRight, Download, Printer, ShieldCheck, Users } from "lucide-react";
import { labelForCount, phraseByGender, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import { cardCopy } from "@/components/cards/cardCopy";
import { CardFrame } from "@/components/cards/CardFrame";
import { longestIsOverall, nobodyWaits, waitingUncut } from "@/components/dashboard/v2/data";
import { SummaryLink } from "@/components/dashboard/v2/parts";
import { Avatar } from "@/components/ui/Avatar";
import { Button, buttonClassName } from "@/components/ui/Button";
import { WaitRuler } from "@/components/ui/charts";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { formatCount, formatDateTime } from "@/lib/format";
import { notMeasured } from "@/lib/notMeasured";
import { memberRoleLabel } from "@/lib/teamMembers";
import {
  elapsedText,
  firstReplyMeasured,
  sheetMedian,
  leadHref,
  listLinkState,
  type ListLinkState,
  loadVsMedian,
  type LeadItem,
  type ListBucket,
  type MemberSnapshot,
  type TeamMedian,
} from "@/lib/teamSnapshotView";
import { memberListPath } from "@/lib/teamLinks";
import { cn } from "@/lib/utils";
import { bucketTitle, openValueText, overdueText, rowName } from "./copy";
import { MemberFieldsCard, type MemberFieldsCardProps } from "./MemberFieldsCard";
import { MemberPeriodSection, type MemberPeriodSectionProps } from "./MemberPeriodSection";
import { SnapshotNotes, truncationNotes } from "./SnapshotNotes";
import { SnapshotStamp } from "./SnapshotStamp";
import { usePrintPalette } from "./usePrintPalette";
import { WaitedText } from "./WaitedText";

/** Clientes esperando mostrados pelo nome; o resto está na lista. */
const VISIBLE_WAITING = 3;
const FOCUS = "rounded-field focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

export interface MemberSheetViewProps {
  snapshot: MemberSnapshot | undefined;
  status: "loading" | "ready" | "error";
  waitingItems: readonly LeadItem[];
  /** Blocos "no período": obedecem ao seletor deles, nunca se misturam com a foto de agora. */
  period?: Omit<MemberPeriodSectionProps, "memberKey" | "labels">;
  /** "Pelos seus campos": foto de agora, como a metade de cima. */
  fields?: MemberFieldsCardProps;
  labels: ResolvedLabels;
  orgName: string;
  /** Fuso da conta. */
  timeZone: string;
  isRefreshing: boolean;
  onBack: () => void;
  onRefresh: () => void;
  onRetry: () => void;
  onDownload: () => void;
  /** Ainda falta ler uma parte do que vai no arquivo. */
  downloadPending?: boolean;
  onPrint: () => void;
  /** Folha "Acesso e permissões" da tela Equipe (`team: manage`). */
  permissionsHref?: string;
  /** Funil desta pessoa, para distribuir os leads de quem saiu. */
  redistributeHref?: string;
}

export function MemberSheetView(props: MemberSheetViewProps) {
  const { snapshot, status, waitingItems, period, fields, labels, orgName, timeZone, onBack, permissionsHref, redistributeHref } = props;
  usePrintPalette();
  const name = snapshot ? rowName(snapshot.member, labels) : t`Ficha da pessoa`;
  const median = snapshot ? sheetMedian(snapshot) : null;
  const removed = snapshot?.member.kind === "removed";
  const role = snapshot?.member.role;
  const roleText = role ? memberRoleLabel({ role }) : null;
  const printedAt = snapshot ? formatDateTime(snapshot.now, { timeZone }) : "";

  return (
    <div data-print-page className="max-w-7xl space-y-4">
      <p className="hidden text-xs text-text-secondary print:block">
        <Trans>{orgName}, números de {printedAt}</Trans>
      </p>
      <PageHeader
        title={name}
        subtitle={removed ? t`Fora da equipe` : (roleText ?? undefined)}
        back={{ onClick: onBack }}
        leading={snapshot && <Avatar name={name} size="lg" className="mr-1" />}
        actions={
          snapshot && (
            <div className="flex w-full flex-wrap gap-2 print:hidden sm:w-auto">
              {permissionsHref && (
                <Link to={permissionsHref} className={buttonClassName("ghost", "md", "min-h-11 px-3")}>
                  <ShieldCheck size={18} aria-hidden="true" />
                  <Trans>Acesso e permissões</Trans>
                </Link>
              )}
              <Button
                variant="secondary"
                className="min-h-11"
                disabled={props.downloadPending}
                aria-describedby={props.downloadPending ? "ficha-planilha-motivo" : undefined}
                onClick={props.onDownload}
              >
                <Download size={18} aria-hidden="true" />
                <Trans>Baixar planilha</Trans>
              </Button>
              {/* Imprimir é do computador: no celular o botão só ocupava a linha. */}
              <Button variant="secondary" className="hidden min-h-11 md:inline-flex" onClick={props.onPrint}>
                <Printer size={18} aria-hidden="true" />
                <Trans>Imprimir</Trans>
              </Button>
            </div>
          )
        }
      />

      {snapshot && props.downloadPending && (
        <p id="ficha-planilha-motivo" className="text-xs text-text-muted print:hidden">
          <Trans>A planilha fica disponível quando os números terminarem de carregar.</Trans>
        </p>
      )}

      {!snapshot && status === "loading" && (
        <div aria-busy="true" className="grid gap-4 lg:grid-cols-12">
          <Skeleton variant="card" className="h-80 lg:col-span-7" />
          <Skeleton variant="card" className="h-80 lg:col-span-5" />
        </div>
      )}
      {!snapshot && status === "error" && (
        <div role="alert" className="rounded-card border border-border bg-surface-raised p-5">
          <p className="mb-3 text-sm text-text-secondary">
            <Trans>Não foi possível carregar a ficha.</Trans>
          </p>
          <Button variant="secondary" className="min-h-11" onClick={props.onRetry}>
            <Trans>Tentar de novo</Trans>
          </Button>
        </div>
      )}

      {snapshot && (
        <>
          <div>
            <SummarySentence snapshot={snapshot} median={median} labels={labels} />
            <SnapshotStamp takenAt={snapshot.now} isRefreshing={props.isRefreshing} onRefresh={props.onRefresh} />
          </div>
          {removed && snapshot.member.open > 0 && <RemovedNotice snapshot={snapshot} labels={labels} href={redistributeHref} />}
          <div className="grid gap-4 lg:grid-cols-12 print:grid-cols-12">
            <div className="min-w-0 lg:col-span-7 print:col-span-7">
              <InServiceCard snapshot={snapshot} median={median} labels={labels} />
            </div>
            <div className="min-w-0 lg:col-span-5 print:col-span-5">
              <PendingCard snapshot={snapshot} waitingItems={waitingItems} labels={labels} />
            </div>
          </div>
          <SnapshotNotes
            className="space-y-1 text-xs text-text-muted"
            notes={[
              ...(snapshot.member.kind === "person" && snapshot.medianTruncated ? [t`Não foi possível comparar com a equipe agora.`] : []),
              ...(snapshot.waitingMeasured ? [t`O tempo de espera é corrido: conta noite e fim de semana.`] : []),
              ...truncationNotes(snapshot.truncated, labels),
            ]}
          />
          {period && <MemberPeriodSection {...period} memberKey={snapshot.member.key} labels={labels} />}
          {fields && <MemberFieldsCard {...fields} memberKey={snapshot.member.key} labels={labels} linkState={listLinkState(snapshot)} />}
        </>
      )}
    </div>
  );
}

// ── Frase-resumo ────────────────────────────────────────────────────────────

/** Montada por regra (sem IA): trecho com zero some, e cada número é um link para a lista dele. */
function SummarySentence({ snapshot, median, labels }: { snapshot: MemberSnapshot; median: TeamMedian | null; labels: ResolvedLabels }) {
  const { member, now } = snapshot;
  const state = listLinkState(snapshot);
  const openHref = memberListPath(member.key, { bucket: "open", now });
  const open = formatCount(member.open);
  const contacts = labelForCount(labels.contact, member.open);
  const contact = labels.contact.one;
  return (
    <p className="max-w-3xl text-lg leading-relaxed text-text-primary md:text-xl md:leading-relaxed">
      {member.open === 0 ? (
        phraseByGender(labels.contact, { m: t`Nenhum ${contact} em atendimento.`, f: t`Nenhuma ${contact} em atendimento.` })
      ) : member.kind === "removed" ? (
        member.open === 1 ? (
          <Trans><SummaryLink to={openHref} state={state}>{open} {contacts}</SummaryLink> continua neste nome.</Trans>
        ) : (
          <Trans><SummaryLink to={openHref} state={state}>{open} {contacts}</SummaryLink> continuam neste nome.</Trans>
        )
      ) : (
        <LoadSentence snapshot={snapshot} median={median} open={open} contacts={contacts} href={openHref} />
      )}{" "}
      {snapshot.waitingMeasured && <WaitingSentence snapshot={snapshot} />}
    </p>
  );
}

/**
 * Quem espera. `waiting` só conta as últimas 48 h: as mais antigas entram à parte, e "ninguém" ou "a mais longa" só se
 * afirma com as duas filas lidas por inteiro (as mesmas regras do resumo do Painel).
 */
function WaitingSentence({ snapshot }: { snapshot: MemberSnapshot }) {
  const { member, now, truncated } = snapshot;
  const { count, olderThanWindow, longestSince } = member.waiting;
  const state = listLinkState(snapshot);
  const waitingHref = memberListPath(member.key, { bucket: "waiting", now });
  const oldHref = memberListPath(member.key, { bucket: "waiting_old", now });
  const uncut = waitingUncut(truncated);
  const waiting = formatCappedCount(count, truncated.waiting);
  const old = formatCappedCount(olderThanWindow, truncated.waitingOld);
  const longest = longestSince === null || !uncut ? null : elapsedText(longestSince, now);

  if (nobodyWaits(member.waiting)) return uncut ? <Trans>Ninguém está esperando resposta.</Trans> : null;
  if (count === 0) {
    return (
      <>
        <SummaryLink to={oldHref} state={state}>
          {olderThanWindow === 1 ? <Trans>{old} cliente espera resposta há mais de 2 dias</Trans> : <Trans>{old} clientes esperam resposta há mais de 2 dias</Trans>}
        </SummaryLink>
        .
      </>
    );
  }
  const overall = longestIsOverall(member.waiting, truncated);
  return (
    <>
      {count === 1 && longest !== null ? (
        <Trans><SummaryLink to={waitingHref} state={state}>{waiting} cliente espera resposta</SummaryLink>, {longest}.</Trans>
      ) : longest !== null && overall ? (
        <Trans><SummaryLink to={waitingHref} state={state}>{waiting} clientes esperam resposta</SummaryLink>; a espera mais longa começou {longest}.</Trans>
      ) : (
        <>
          <SummaryLink to={waitingHref} state={state}>
            {count === 1 ? <Trans>{waiting} cliente espera resposta</Trans> : <Trans>{waiting} clientes esperam resposta</Trans>}
          </SummaryLink>
          .
        </>
      )}
      {olderThanWindow > 0 && (
        <>
          {" "}
          <SummaryLink to={oldHref} state={state}>
            {olderThanWindow === 1 ? <Trans>Mais {old} espera há mais de 2 dias</Trans> : <Trans>Mais {old} esperam há mais de 2 dias</Trans>}
          </SummaryLink>
          .
        </>
      )}
      {count > 1 && longest !== null && !overall && (
        <>
          {" "}
          <Trans>Nas últimas 48 h, a espera mais longa começou {longest}.</Trans>
        </>
      )}
    </>
  );
}

function LoadSentence(props: { snapshot: MemberSnapshot; median: TeamMedian | null; open: string; contacts: string; href: string }) {
  const { open, contacts, href } = props;
  const state = listLinkState(props.snapshot);
  switch (loadVsMedian(props.snapshot.member.open, props.median?.open)) {
    case "below":
      return <Trans><SummaryLink to={href} state={state}>{open} {contacts} em atendimento</SummaryLink>, abaixo da mediana da equipe.</Trans>;
    case "near":
      return <Trans><SummaryLink to={href} state={state}>{open} {contacts} em atendimento</SummaryLink>, perto da mediana da equipe.</Trans>;
    case "above":
      return <Trans><SummaryLink to={href} state={state}>{open} {contacts} em atendimento</SummaryLink>, acima da mediana da equipe.</Trans>;
    case "almost_double":
      return <Trans><SummaryLink to={href} state={state}>{open} {contacts} em atendimento</SummaryLink>, quase o dobro da mediana da equipe.</Trans>;
    case "more_than_double":
      return <Trans><SummaryLink to={href} state={state}>{open} {contacts} em atendimento</SummaryLink>, mais que o dobro da mediana da equipe.</Trans>;
    case null:
      return <Trans><SummaryLink to={href} state={state}>{open} {contacts} em atendimento</SummaryLink>.</Trans>;
  }
}

function RemovedNotice({ snapshot, labels, href }: { snapshot: MemberSnapshot; labels: ResolvedLabels; href?: string }) {
  const count = formatCount(snapshot.member.open);
  const contacts = labelForCount(labels.contact, snapshot.member.open);
  const many = labels.contact.many;
  return (
    <div className="flex items-start gap-3 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 p-4">
      <Users size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-text-secondary" />
      <div className="min-w-0 space-y-2 text-sm">
        <p className="font-semibold text-text-primary">
          {snapshot.member.open === 1 ? t`${count} ${contacts} precisa de outra pessoa` : t`${count} ${contacts} precisam de outra pessoa`}
        </p>
        <p className="text-text-secondary">
          <Trans>No Funil, selecione em lote e escolha quem assume. O histórico das conversas continua com cada cliente.</Trans>
        </p>
        {href && (
          <Link to={href} className={buttonClassName("primary", "md", "min-h-11 print:hidden")}>
            {phraseByGender(labels.contact, { m: t`Distribuir os ${many}`, f: t`Distribuir as ${many}` })}
          </Link>
        )}
      </div>
    </div>
  );
}

// ── Em atendimento agora ────────────────────────────────────────────────────

function InServiceCard({ snapshot, median, labels }: { snapshot: MemberSnapshot; median: TeamMedian | null; labels: ResolvedLabels }) {
  const { member, now, stages } = snapshot;
  const state = listLinkState(snapshot);
  const copy = cardCopy("member_in_service", labels);
  const open = formatCount(member.open);
  const contacts = labelForCount(labels.contact, member.open);
  const value = openValueText(member.openValue);
  const counts = new Map(member.byStage.map((s) => [s.stageId, s.count]));
  const max = Math.max(1, ...member.byStage.map((s) => s.count));
  const boards = [...new Map(stages.map((s) => [s.boardId, s.boardName]))];
  const withAi = formatCount(member.withAi);
  const viaNumber = formatCount(member.viaNumber);
  return (
    <CardFrame
      title={copy.title}
      definition={copy.definition}
      status={member.open === 0 ? "empty" : "ready"}
      emptyText={t`Nada em atendimento agora.`}
      className="print:break-inside-avoid"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 text-sm text-text-secondary tabular-nums">
        <Link to={memberListPath(member.key, { bucket: "open", now })} state={state} className={cn("flex min-h-11 items-baseline gap-x-2 hover:bg-surface-overlay", FOCUS)}>
          <span className="text-3xl font-bold text-text-primary">{open}</span>
          <span>{contacts}</span>
        </Link>
        {/* Fora do link: não há lista que some valores. */}
        {value && <span><Trans>{value} em aberto</Trans></span>}
      </div>
      {median && <LoadBar open={member.open} median={median.open} />}
      {boards.map(([boardId, boardName]) => (
        <div key={boardId} className="mt-3">
          {boards.length > 1 && <h3 className="text-xs font-medium text-text-muted">{boardName}</h3>}
          <ul>
            {stages.filter((s) => s.boardId === boardId).map((s) => {
              const count = counts.get(s.stageId) ?? 0;
              return (
                <li key={s.stageId}>
                  <Link
                    to={memberListPath(member.key, { bucket: "stage", stageId: s.stageId, now })}
                    state={state}
                    className={cn("flex min-h-11 items-center gap-3 text-sm hover:bg-surface-overlay print:min-h-7", FOCUS)}
                  >
                    <span className="flex w-2/5 min-w-0 shrink-0 items-center gap-2 text-text-primary">
                      <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-sm" style={{ background: s.color }} />
                      <span className="min-w-0 break-words">{s.name}</span>
                    </span>
                    <span aria-hidden="true" className="h-2 min-w-0 flex-1">
                      <span className="block h-2 rounded-sm" style={{ width: `${(count / max) * 100}%`, background: s.color }} />
                    </span>
                    <span className="w-10 shrink-0 text-right font-semibold text-text-primary tabular-nums">{formatCount(count)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {(member.withAi > 0 || member.viaNumber > 0) && (
        <p className="mt-2 text-xs text-text-muted tabular-nums">
          {member.viaNumber > 0 && <Trans>{viaNumber} pelo número conectado, sem responsável definido.</Trans>}{" "}
          {member.withAi > 0 && <Trans>{withAi} com a IA como responsável.</Trans>}
        </p>
      )}
    </CardFrame>
  );
}

/** Carga da pessoa com a marca da mediana da equipe. Tom único: carga não é nota. */
function LoadBar({ open, median }: { open: number; median: number }) {
  const scale = Math.max(open, median, 1) * 1.12;
  const mark = (median / scale) * 100;
  const medianText = formatCount(median);
  const openText = formatCount(open);
  return (
    <div role="img" aria-label={t`${openText} em atendimento; a mediana da equipe é ${medianText}`} className="mt-1 pb-5">
      <div className="relative h-2.5 rounded-sm bg-surface-sunken">
        <span className="absolute inset-y-0 left-0 rounded-sm bg-brand-500" style={{ width: `${(open / scale) * 100}%` }} />
        <span className="absolute -inset-y-1 w-0.5 bg-text-primary ring-1 ring-surface-raised" style={{ left: `${mark}%` }} />
        <span
          className="absolute top-3.5 -translate-x-1/2 whitespace-nowrap text-xs text-text-secondary tabular-nums"
          style={{ left: `${Math.min(88, Math.max(12, mark))}%` }}
        >
          <Trans>equipe {medianText}</Trans>
        </span>
      </div>
    </div>
  );
}

// ── O que está pendente ─────────────────────────────────────────────────────

function PendingCard({ snapshot, waitingItems, labels }: { snapshot: MemberSnapshot; waitingItems: readonly LeadItem[]; labels: ResolvedLabels }) {
  const { member, now, waitingMeasured } = snapshot;
  const state = listLinkState(snapshot);
  const copy = cardCopy("member_pending", labels);
  const stageNames = new Map(snapshot.stages.map((s) => [s.stageId, s.name]));
  const count = member.waiting.count;
  const total = formatCount(count);
  const firstMeasured = firstReplyMeasured(snapshot);
  const queues: { bucket: ListBucket; value: number; text: string; hint: string | null }[] = [
    {
      bucket: "no_first_reply",
      value: firstMeasured ? member.noFirstReply : 0,
      text: firstMeasured ? formatCount(member.noFirstReply) : "—",
      hint: firstMeasured ? null : notMeasured(),
    },
    { bucket: "stalled", value: member.stalled, text: formatCount(member.stalled), hint: t`há mais de 7 dias` },
    { bucket: "no_contact", value: member.noContact, text: formatCount(member.noContact), hint: t`além do prazo da etapa` },
    { bucket: "tasks", value: member.overdueTasks, text: overdueText(member), hint: null },
  ];
  if (waitingMeasured && member.waiting.olderThanWindow > 0) {
    const old = member.waiting.olderThanWindow;
    queues.unshift({ bucket: "waiting_old", value: old, text: formatCount(old), hint: null });
  }
  return (
    <CardFrame title={copy.title} definition={copy.definition} className="print:break-inside-avoid">
      {!waitingMeasured ? (
        <p className="py-2 text-sm text-text-muted">
          <Trans>Tempo de espera: não medido.</Trans>
        </p>
      ) : count === 0 ? (
        // As de mais de 48 h têm a própria linha, logo abaixo.
        nobodyWaits(member.waiting) &&
        waitingUncut(snapshot.truncated) && (
          <p className="py-2 text-sm text-text-secondary">
            <Trans>Ninguém esperando resposta.</Trans>
          </p>
        )
      ) : (
        <>
          <Link to={memberListPath(member.key, { bucket: "waiting", now })} state={state} className={cn("block min-h-11 px-2 hover:bg-surface-overlay", FOCUS)}>
            <span className="text-sm font-semibold text-text-primary">
              {count === 1 ? t`${total} cliente esperando` : t`${total} clientes esperando`}
            </span>
            <WaitRuler waitsMs={member.waiting.since.map((s) => now - s)} showScale />
          </Link>
          <ul className="mt-2 divide-y divide-border-subtle">
            {waitingItems.slice(0, VISIBLE_WAITING).map((item) => {
              const contact = item.contactName ?? item.title;
              const stage = stageNames.get(item.stageId);
              return (
                <li key={item.conversationId ?? item.leadId}>
                  <Link to={leadHref(item)} className={cn("flex min-h-[52px] items-center gap-3 py-1.5 hover:bg-surface-overlay", FOCUS)}>
                    <Avatar name={contact} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-text-primary print:whitespace-normal">{contact}</span>
                      {stage && <span className="block truncate text-xs text-text-secondary">{stage}</span>}
                    </span>
                    <WaitedText since={item.since} now={now} className="shrink-0" />
                    <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-text-muted print:hidden" />
                  </Link>
                </li>
              );
            })}
          </ul>
          {waitingItems.length > 0 && count > VISIBLE_WAITING && (
            <Link
              to={memberListPath(member.key, { bucket: "waiting", now })}
              state={state}
              className={cn("flex min-h-11 items-center text-sm font-medium text-brand-500 print:hidden", FOCUS)}
            >
              <Trans>Ver todas as {total} conversas esperando</Trans>
            </Link>
          )}
        </>
      )}
      <ul className="mt-1 divide-y divide-border-subtle border-t border-border-subtle">
        {queues.map((q) => {
          const zero = q.value === 0;
          const content = (
            <>
              <span className={cn("w-12 shrink-0 text-lg font-bold tabular-nums", zero ? "font-normal text-text-muted" : "text-text-primary")}>
                {q.text}
              </span>
              <span className="min-w-0 flex-1">
                <span className={cn("block text-sm", zero ? "text-text-muted" : "text-text-primary")}>{bucketTitle(q.bucket, labels)}</span>
                {q.hint && (!zero || (q.bucket === "no_first_reply" && !firstMeasured)) && <span className="block text-xs text-text-secondary">{q.hint}</span>}
              </span>
              {!zero && <ChevronRight size={18} aria-hidden="true" className="shrink-0 text-text-muted print:hidden" />}
            </>
          );
          const box = "flex min-h-[52px] items-center gap-2 py-1.5 print:min-h-9";
          return (
            <li key={q.bucket}>
              {zero ? (
                <div className={box}>{content}</div>
              ) : (
                <Link to={memberListPath(member.key, { bucket: q.bucket, now })} state={state} className={cn(box, FOCUS, "hover:bg-surface-overlay")}>
                  {content}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </CardFrame>
  );
}
