import { useParams, useSearchParams } from "react-router";
import { t } from "@lingui/core/macro";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CardDataProvider, useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { usePageTitle } from "@/hooks/usePageTitle";
import { usePermissions } from "@/hooks/usePermissions";
import { zonedToday } from "@/lib/agendaZone";
import { downloadCsv, fileSlug, toCsv } from "@/lib/csv";
import { convexErrorOr } from "@/lib/errors";
import { formatCount } from "@/lib/format";
import { TAB_ROUTES } from "@/lib/routes";
import { isDocumentId, TEAM_NOW_PATH } from "@/lib/teamSnapshotView";
import { rowName } from "./copy";
import { memberFieldRows, memberPeriodRows, memberSheetRows } from "./csvRows";
import { MemberSheetView } from "./MemberSheetView";
import { NoAccess, TeamReportRoute, type TeamReportContext } from "./TeamReportRoute";
import { useFieldChoice } from "./useFieldChoice";
import { usePeriodChoice } from "./usePeriodChoice";
import { isRefusal, useBack, useInitialSnapshotNow, useSyncSnapshotParam } from "./useSnapshotNow";

/** Ficha da pessoa: `/app/equipe/:memberId?em=<instante da foto>`. */
export function MemberSheetPage() {
  const { memberId } = useParams();
  const initialNow = useInitialSnapshotNow();
  return (
    <TeamReportRoute>
      {(context) =>
        isDocumentId(memberId) ? (
          <CardDataProvider key={memberId} initialNow={initialNow}>
            <MemberSheet {...context} memberId={memberId as Id<"teamMembers">} />
          </CardDataProvider>
        ) : (
          <NoAccess description={t`Este endereço não é de uma pessoa da equipe.`} />
        )
      }
    </TeamReportRoute>
  );
}

function MemberSheet({ organizationId, access, memberId }: TeamReportContext & { memberId: Id<"teamMembers"> }) {
  useSyncSnapshotParam();
  const { labels, orgName, timeZone, isReady } = useOrgLabels(organizationId);
  const { can } = usePermissions(organizationId);
  const { now, isRefreshing, refresh } = useCardData();
  const { data, status, error, retry } = useCardQuery(api.team.getMemberSnapshot, { organizationId, memberId, now, withMedian: true });

  // Janela de 7 ou 30 dias até hoje é livre; outra exige o módulo Relatórios.
  const freeOnly = access.reports !== "on";
  const period = usePeriodChoice({ now, timeZone, freeOnly });
  const [params, setParams] = useSearchParams();
  const compareParam = params.get("comparar");
  // Na própria ficha a comparação é consigo mesmo: já vem ligada.
  const compare = compareParam === null ? !access.canSeeTeam : compareParam === "1";
  const periodArgs = isReady ? { organizationId, ...period.range, now } : null;
  const periodQuery = useCardQuery(
    api.team.getMemberPeriod,
    periodArgs ? { ...periodArgs, memberId, ...(compare ? { compare } : {}) } : "skip"
  );
  // Só o valor do meio, arredondado: serve à gestão e ao atendente. Quem saiu não se compara.
  const compares = data?.member.kind === "person";
  const comparison = useCardQuery(api.team.getMyComparison, periodArgs && compares ? periodArgs : "skip");
  // Com a leitura da equipe cortada, a mediana seria a de uma parte dela.
  const medianTruncated = comparison.data?.truncated === true;
  const periodMedian = comparison.data?.enough && !medianTruncated ? comparison.data.median : null;

  const hasWaiting = data !== undefined && data.waitingMeasured && data.member.waiting.count > 0;
  const waiting = useCardQuery(
    api.team.getMemberLeads,
    hasWaiting ? { organizationId, memberKey: memberId, bucket: "waiting", now } : "skip"
  );
  const waitingItems = waiting.data?.items ?? [];

  const fields = useCardQuery(api.team.getMemberFields, { organizationId, memberId, now });
  const [chosenFields, chooseFields] = useFieldChoice(organizationId);

  const name = data ? rowName(data.member, labels) : null;
  usePageTitle(name);
  const back = useBack(access.canSeeTeam ? TEAM_NOW_PATH : TAB_ROUTES.dashboard);

  if (isRefusal(error)) return <NoAccess description={convexErrorOr(error, t`Você só pode ver a sua própria ficha.`)} />;

  const downloadPending =
    isRefreshing || periodQuery.status === "loading" || fields.status === "loading" || (compares && comparison.status === "loading") || (hasWaiting && waiting.status === "loading");
  const download = () => {
    if (!data || name === null || downloadPending) return;
    const loaded = formatCount(waitingItems.length);
    const total = formatCount(waiting.data?.total ?? 0);
    const gaps = [
      ...(hasWaiting && waiting.status === "error" ? [t`Faltam os clientes esperando: não foi possível carregar a lista.`] : []),
      ...(waiting.data?.nextCursor ? [t`Dos clientes esperando, o arquivo leva ${loaded} de ${total}.`] : []),
      ...(periodQuery.status === "error" ? [t`Faltam os números do período: não foi possível carregar.`] : []),
      ...(fields.status === "error" ? [t`Faltam os números pelos campos da conta: não foi possível carregar.`] : []),
      ...(compares && comparison.status === "error" ? [t`Falta a mediana da equipe no período: não foi possível carregar.`] : []),
    ];
    const rows = [
      ...memberSheetRows({ snapshot: data, waiting: waitingItems, name, orgName, labels, timeZone, gaps }),
      ...(periodQuery.data ? [[], ...memberPeriodRows({ result: periodQuery.data, median: periodMedian, medianTruncated, labels })] : []),
      ...(fields.data ? memberFieldRows({ data: fields.data, chosen: chosenFields, labels }) : []),
    ];
    downloadCsv(`${fileSlug(`${orgName} ${name}`)}-${zonedToday(data.now, timeZone)}.csv`, toCsv(rows));
  };

  return (
    <MemberSheetView
      snapshot={data}
      status={status}
      waitingItems={waitingItems}
      period={{
        ...period,
        result: periodQuery.data,
        status: periodQuery.status,
        refusal: isRefusal(periodQuery.error) ? convexErrorOr(periodQuery.error, t`Não foi possível carregar os números do período.`) : null,
        median: periodMedian,
        medianTruncated,
        compare,
        onCompareChange: (on) =>
          setParams(
            (prev) => {
              const next = new URLSearchParams(prev);
              next.set("comparar", on ? "1" : "0");
              return next;
            },
            { replace: true, preventScrollReset: true }
          ),
        freeOnly,
        // `can_enable` é a resposta do servidor para "o módulo está desligado e você pode ligar".
        enableReportsHref: access.reports === "can_enable" ? `${TAB_ROUTES.settings}?secao=central` : undefined,
        onRetry: periodQuery.retry,
      }}
      fields={{ data: fields.data, status: fields.status, chosen: chosenFields, onChoose: chooseFields, onRetry: fields.retry }}
      labels={labels}
      orgName={orgName}
      timeZone={timeZone}
      isRefreshing={isRefreshing}
      onBack={back}
      onRefresh={refresh}
      onRetry={retry}
      onDownload={download}
      downloadPending={downloadPending}
      onPrint={() => window.print()}
      permissionsHref={can("team", "manage") ? `${TAB_ROUTES.team}?member=${memberId}` : undefined}
      redistributeHref={access.canSeeTeam ? `${TAB_ROUTES.board}?owner=${memberId}` : undefined}
    />
  );
}
