/** Funil agora: a foto que o Painel já lê, por etapa e com valor; em Relatórios, também quem entrou no período. */
import { useState } from "react";
import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ChevronRight } from "lucide-react";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import type { CardProps } from "@/components/cards/registry";
import { snapshotCut, type MemberSnapshot, type TeamSnapshot } from "@/components/dashboard/v2/data";
import { BarList } from "@/components/ui/charts";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import type { CsvCell } from "@/lib/csv";
import { formatCappedCount } from "@/lib/dashboardOverview";
import { formatCount } from "@/lib/format";
import { funnelOf } from "@/lib/funnelNow";
import { moneyTotalsText } from "@/lib/reportNumbers";
import { memberListPath } from "@/lib/teamLinks";
import { api } from "../../../../convex/_generated/api";
import { labelForCount, phraseByGender } from "../../../../convex/lib/orgLabels";
import { useCentral } from "./data";
import { cutText, ReportCard } from "./parts";

/** Quem vê a equipe lê a conta; os outros, a própria ficha. É a leitura dos cartões vizinhos: o provedor faz uma só. */
function useFunnelSnapshot({ organizationId, canSeeTeam = false, viewerId, memberId = viewerId }: CardProps, when: boolean) {
  const { now } = useCardData();
  const team = useCardQuery(api.team.getTeamSnapshot, when && canSeeTeam ? { organizationId, now } : "skip");
  const mine = useCardQuery(
    api.team.getMemberSnapshot,
    when && !canSeeTeam && memberId ? { organizationId, memberId, now } : "skip",
  );
  const read = canSeeTeam ? team : mine;
  const data: TeamSnapshot | MemberSnapshot | undefined = read.data;
  const counts = data && ("totals" in data ? data.totals : data.member);
  const listKey = data && ("totals" in data ? "all" : data.member.key);
  return { read, data, counts, listKey, forbidden: !canSeeTeam && !memberId };
}

export function FunnelNowCard(props: CardProps) {
  const { filters, labels, memberId } = props;
  const [mode, setMode] = useState<"now" | "entered">("now");
  const [picked, setPicked] = useState<string | null>(null);
  // O Painel não tem período nesta camada: "Entraram no período" é só de Relatórios (que não passa `memberId`).
  const canSwitch = memberId === undefined;
  const entered = canSwitch && mode === "entered";
  // A foto conhece etapa e funil, mas não origem, unidade nem número; a pessoa escolhida em Relatórios também não.
  const onlyBoard = !!(filters.memberId || filters.sourceId || filters.channelConfigId || filters.unitId);
  const { read, data, counts, listKey, forbidden } = useFunnelSnapshot(props, !onlyBoard);
  const central = useCentral(props, { when: entered });
  const enteredBlocked = !!filters.boardId;

  const funnel = data && counts && funnelOf(counts, data.stages, filters.boardId);
  const boards = funnel?.boards ?? [];
  const board = boards.find((b) => b.boardId === picked) ?? boards[0];
  const currency = funnel?.value?.[0]?.currency ?? "BRL";
  const stageItems = (board?.stages ?? []).map((s) => ({
    key: s.stageId as string,
    label: s.name,
    value: s.count,
    dotColor: s.color,
    hint: s.openValue && s.openValue.length > 0 ? moneyTotalsText(s.openValue, currency) : undefined,
    href: listKey && data ? memberListPath(listKey, { bucket: "stage", stageId: s.stageId, now: data.now }) : undefined,
  }));
  const enteredItems = (central.data?.funnel ?? []).map((s) => ({ key: s.stageId as string, label: s.name, value: s.count, dotColor: s.color }));

  const total = enteredItems.reduce((sum, s) => sum + s.value, 0);
  const totalText = formatCount(total);
  const contacts = labelForCount(labels.contact, total);
  // Na troca de modo os botões continuam na tela: o estado da leitura vale só para a lista.
  const reads = entered ? (enteredBlocked ? [] : [central]) : onlyBoard ? [] : [read];
  // Com filtro de unidade a foto de agora não existe, mas a de quem entrou sim.
  const block = (entered ? enteredBlocked || !!(filters.memberId || filters.sourceId) : onlyBoard) ? ("filter" as const) : undefined;
  const cut = data && snapshotCut(data.truncated, labels, ["leads", "contacts"]);
  return (
    <ReportCard
      card={props}
      forbidden={forbidden}
      subtitle={entered && !block ? t`${totalText} ${contacts} do período, pela etapa em que estão agora` : undefined}
      reads={reads}
      truncated={entered ? central.data?.truncated : !!cut}
      truncatedText={entered ? cutText.central() : cut}
      rows={
        block
          ? undefined
          : entered
            ? [[t`Etapa`, t`Quantidade`], ...enteredItems.map((s): CsvCell[] => [s.label, s.value])]
            : [
                [t`Funil`, t`Etapa`, t`Quantidade`, t`Valor em aberto`],
                ...boards.flatMap((b) =>
                  b.stages.map((s): CsvCell[] => [b.name, s.name, s.count, s.openValue?.length ? moneyTotalsText(s.openValue, currency) : ""]),
                ),
              ]
      }
    >
      {canSwitch && (
        <div className="mb-3 print:hidden">
          <SegmentedControl
            size="sm"
            ariaLabel={t`O que o funil mostra`}
            value={mode}
            onValueChange={(v) => setMode(v as "now" | "entered")}
            options={[
              { value: "now", label: t`Agora` },
              { value: "entered", label: t`Entraram no período` },
            ]}
          />
        </div>
      )}
      {block ? (
        <p className="py-4 text-sm text-text-muted">
          <Trans>Este número ainda não está disponível com este filtro.</Trans>
        </p>
      ) : entered ? (
        <BarList items={enteredItems} formatValue={formatCount} ariaLabel={cardCopy(props.widgetId, labels).title} emptyText={t`Ninguém novo no período.`} />
      ) : (
        <>
          {funnel && funnel.open > 0 && (
            <FunnelHeader
              open={formatCappedCount(funnel.open, data?.truncated.leads ?? false)}
              name={activeName(labels.contact, funnel.open)}
              // Com um funil filtrado não há lista só dele: o número fica sem link.
              href={listKey && data && !filters.boardId ? memberListPath(listKey, { bucket: "open", now: data.now }) : undefined}
              value={funnel.value && (funnel.value.length > 0 ? moneyTotalsText(funnel.value, currency) : null)}
            />
          )}
          {boards.length > 1 && (
            <div className="mb-3 print:hidden">
              <Select
                aria-label={t`Qual funil mostrar`}
                value={board?.boardId ?? ""}
                onValueChange={setPicked}
                options={boards.map((b) => ({ value: b.boardId, label: b.name }))}
              />
            </div>
          )}
          <BarList items={stageItems} formatValue={formatCount} ariaLabel={cardCopy(props.widgetId, labels).title} emptyText={t`Nada em aberto no funil agora.`} />
        </>
      )}
    </ReportCard>
  );
}

function activeName(contact: CardProps["labels"]["contact"], count: number): string {
  const word = labelForCount(contact, count);
  return count === 1 ? phraseByGender(contact, { m: t`${word} ativo`, f: t`${word} ativa` }) : phraseByGender(contact, { m: t`${word} ativos`, f: t`${word} ativas` });
}

/** `value`: `null` = ninguém anotou valor; `undefined` = o servidor ainda não separa por etapa. */
function FunnelHeader({ open, name, href, value }: { open: string; name: string; href?: string; value: string | null | undefined }) {
  const number = (
    <>
      <span className="text-2xl font-bold text-text-primary">{open}</span> <span className="text-sm text-text-secondary">{name}</span>
    </>
  );
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 tabular-nums">
      {href ? (
        <Link
          to={href}
          className="-mx-2 inline-flex min-h-11 items-center gap-1.5 rounded-field px-2 hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {number}
          <ChevronRight size={16} className="shrink-0 text-text-muted" aria-hidden="true" />
        </Link>
      ) : (
        <p className="flex min-h-11 items-center gap-1.5">{number}</p>
      )}
      {value !== undefined && <p className="text-sm text-text-secondary">{value === null ? <Trans>sem valor anotado</Trans> : <Trans>{value} em aberto</Trans>}</p>}
    </div>
  );
}
