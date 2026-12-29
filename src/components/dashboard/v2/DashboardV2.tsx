import { lazy, Suspense, useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Skeleton } from "@/components/ui/Skeleton";
import { CardDataProvider, useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CARD_COMPONENTS, getCardComponent } from "@/components/cards/registry";
import { AiActivationBanner, useShowAiActivation } from "@/components/onboarding/AiActivationBanner";
import { OnboardingChecklist } from "@/components/onboarding/OnboardingChecklist";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useNow } from "@/hooks/useNow";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { usePageTitle } from "@/hooks/usePageTitle";
import { usePermissions } from "@/hooks/usePermissions";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { DASHBOARD_LAYERS, LAYER_PARAM, layerOf, needsReportsModule, PERIOD_PARAM, periodChoices, periodRange } from "@/lib/dashboardV2";
import { shownItems } from "@/lib/reportsScreen";
import { TAB_ROUTES } from "@/lib/routes";
import { VOCAB } from "@/lib/vocab";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { DashboardV2View, NO_FILTERS } from "./DashboardV2View";
import { isStarting } from "./self";
import { useAccountFacts } from "./useAccountFacts";
import { useDashboardLayout } from "./useDashboardLayout";

/** Sob demanda: traz o `dnd-kit`, que só o modo Personalizar usa. */
const DashboardCustomizer = lazy(() => import("./DashboardCustomizer").then((m) => ({ default: m.DashboardCustomizer })));

export interface DashboardV2Props {
  organizationId: Id<"organizations">;
  memberId: Id<"teamMembers">;
  canSeeTeam: boolean;
  /** Módulo Relatórios ligado: libera "Hoje" e "Este mês". */
  reportsOn: boolean;
}

/** Painel em três camadas. Montado só com `reports.getAccess().enabled` (`DashboardPage`). */
export function DashboardV2(props: DashboardV2Props) {
  usePageTitle(VOCAB.dashboard.title);
  return (
    <CardDataProvider>
      <Content {...props} />
    </CardDataProvider>
  );
}

function Content({ organizationId, memberId, canSeeTeam, reportsOn }: DashboardV2Props) {
  const account = useOrgLabels(organizationId);
  const layout = useDashboardLayout(organizationId, canSeeTeam);
  const facts = useAccountFacts(organizationId, layout?.items);
  const { member, can } = usePermissions(organizationId);
  const { now, updatedAt, isRefreshing, refresh } = useCardData();
  const clock = useNow();
  const tabs = useMediaQuery("(max-width: 767px)");
  const layer = useSearchParamState(LAYER_PARAM_KEY, LAYER_PARAM, { preventScrollReset: true });
  const period = useSearchParamState(PERIOD_PARAM_KEY, PERIOD_PARAM, { preventScrollReset: true });

  const periods = periodChoices(reportsOn);
  const periodKey = periods.includes(period.value) ? period.value : "30";
  const canConfigure = can("settings", "manage");
  const showAiActivation = useShowAiActivation(organizationId, canConfigure);
  const navigate = useNavigate();
  const [mode, setMode] = useState<"view" | "edit" | "left">("view");

  // Uma falha passageira da leitura do layout não desmonta a edição em curso.
  const [lastSaved, setLastSaved] = useState(layout?.saved ?? null);
  if (layout?.saved && layout.saved !== lastSaved) setLastSaved(layout.saved);

  // As mesmas leituras dos cartões à vista (o provedor faz uma só). Com a aba "Tendências" aberta nada é
  // lido aqui: a foto não é dela.
  const snapshotInView = !tabs || layer.value !== "trends";
  const team = useCardQuery(api.team.getTeamSnapshot, canSeeTeam && snapshotInView ? { organizationId, now } : "skip");
  const mine = useCardQuery(api.team.getMemberSnapshot, !canSeeTeam && snapshotInView ? { organizationId, memberId, now } : "skip");
  const [known, setKnown] = useState<{ people: number | null; starting: boolean }>({ people: null, starting: false });
  const people = team.data?.activePeople;
  const starting = mine.data ? isStarting(mine.data) : undefined;
  useEffect(() => {
    if (people !== undefined) setKnown((k) => ({ ...k, people }));
  }, [people]);
  useEffect(() => {
    if (starting !== undefined) setKnown((k) => ({ ...k, starting }));
  }, [starting]);

  if (!account.isReady || !layout) return <DashboardSkeleton />;

  // Sem a foto (erro, ou link direto para "Tendências") os cartões de equipe aparecem: só somem com a certeza de 1 pessoa.
  const waitingPeople = canSeeTeam && snapshotInView && (people ?? known.people) === null && team.status !== "error";
  const count = people ?? known.people ?? (waitingPeople ? null : Infinity);
  const has = (widgetId: string) => getCardComponent(widgetId, CARD_COMPONENTS) !== null && (reportsOn || !needsReportsModule(widgetId));
  const items = shownItems(layout.items, { ...facts, members: count ?? 0 }, { canSeeTeam, has }).filter(
    (item) => !((starting ?? known.starting) && item.widgetId === "my_leads_by_stage"),
  );
  const layers = DASHBOARD_LAYERS.filter((l) => items.some((item) => layerOf(item.widgetId) === l));

  const range = { ...periodRange(periodKey, now, account.timeZone), preset: periodKey };
  const page = layout.saved?.pages[0];

  const editing = layout.saved ?? lastSaved;
  if (mode === "edit" && editing?.pages[0]) {
    return (
      <Suspense fallback={<DashboardSkeleton />}>
        <DashboardCustomizer
          layout={editing}
          page={editing.pages[0]}
          card={{ organizationId, memberId, canSeeTeam, labels: account.labels, period: range, filters: NO_FILTERS }}
          shown={items}
          people={count ?? Infinity}
          reportsOn={reportsOn}
          onExit={() => setMode("left")}
        />
      </Suspense>
    );
  }
  return (
    <DashboardV2View
      organizationId={organizationId}
      memberId={memberId}
      canSeeTeam={canSeeTeam}
      labels={account.labels}
      timeZone={account.timeZone}
      firstName={member?.name.split(" ")[0]}
      clock={clock}
      updatedAt={updatedAt}
      isRefreshing={isRefreshing}
      onRefresh={refresh}
      items={items}
      pending={waitingPeople}
      tabs={tabs}
      layers={layers}
      layer={layers.includes(layer.value) || layers.length === 0 ? layer.value : layers[0]}
      onLayerChange={(next) => layer.set(next)}
      periods={periods}
      periodKey={periodKey}
      period={range}
      onPeriodChange={(next) => period.set(next)}
      onCustomize={page && !waitingPeople ? () => setMode("edit") : undefined}
      focusCustomize={mode === "left"}
      top={
        canConfigure ? (
          <>
            {showAiActivation && <AiActivationBanner onClick={() => navigate(TAB_ROUTES.settings)} />}
            <OnboardingChecklist organizationId={organizationId} />
          </>
        ) : null
      }
    />
  );
}

const LAYER_PARAM_KEY = "camada";
const PERIOD_PARAM_KEY = "periodo";

export function DashboardSkeleton() {
  return (
    <div className="max-w-7xl space-y-4">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-6 w-full max-w-xl" />
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton variant="card" className="h-56" />
        <Skeleton variant="card" className="h-56" />
      </div>
    </div>
  );
}
