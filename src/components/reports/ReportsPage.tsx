import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { useQuery } from "convex/react";
import { toast } from "sonner";
import type { FunctionReturnType } from "convex/server";
import { t } from "@lingui/core/macro";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { localDayHour } from "../../../convex/lib/metricsRead";
import { capitalizeLabel, phraseByGender, type ResolvedLabels } from "../../../convex/lib/orgLabels";
import { CardDataProvider, useCardData } from "@/components/cards/CardDataProvider";
import { CardGrid, gridItemKey, type CardGridItem } from "@/components/cards/CardGrid";
import { getCardComponent, type CardFilters } from "@/components/cards/registry";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { usePrintPalette } from "@/components/teamReport/usePrintPalette";
import { Skeleton } from "@/components/ui/Skeleton";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useNow } from "@/hooks/useNow";
import { useOrgLabels } from "@/hooks/useOrgLabels";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useOrgTimezoneOrNull } from "@/hooks/useOrgTimezone";
import { usePageTitle } from "@/hooks/usePageTitle";
import type { ReportsAccessResult } from "@/hooks/useReportsAccess";
import { downloadCsv, fileSlug, toCsv, type CsvCell } from "@/lib/csv";
import { periodWrites, readPeriod, resolveChoice, type PeriodChoice } from "@/lib/reportPeriod";
import { cardIdentity, type CreatedCard, type LayoutItem } from "@/lib/layoutDraft";
import { memberSheetPath } from "@/lib/teamLinks";
import { dismissConversionNote, isConversionNoteDismissed, wantsCohortNote } from "@/lib/reportsPrefs";
import { missingRequirement, pageId, pageTitle, requestedPage, shownItems, type AccountFacts } from "@/lib/reportsScreen";
import { widgetNeedsTeamAccess } from "../../../convex/lib/widgetCatalog";
import { writeParams } from "@/lib/searchParamState";
import { VOCAB } from "@/lib/vocab";
import { selectFields, type FieldDef } from "./cards/data";
import { hasOwnMemberWord } from "./cards/labels";
import { CreatePageDialog, DeletePageDialog, RenamePageDialog, type OwnPage } from "./PageDialogs";
import { ReportsPageProvider, type CardSheet, type ReportsPageValue } from "./reportsContext";
import { ReportsView, type FilterKey, type PageFilter } from "./ReportsView";

/** Sob demanda: traz o `dnd-kit`, que só o modo Personalizar usa. */
const PageCustomizer = lazy(() => import("@/components/customize/PageCustomizer").then((m) => ({ default: m.PageCustomizer })));

type Layout = FunctionReturnType<typeof api.dashboardLayouts.get>;

interface Named {
  _id: string;
  name: string;
}
interface MemberDoc extends Named {
  type: "human" | "ai";
  removedAt?: number;
}

const FILTER_PARAM: Record<FilterKey, string> = { board: "funil", source: "origem", member: "pessoa", unit: "unidade" };

/** Contêiner da tela nova: assina o layout e o que a conta tem; os números, cada cartão lê uma vez. */
export function ReportsPage({ access }: { access: ReportsAccessResult }) {
  usePageTitle(VOCAB.reports.title);
  usePrintPalette();
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { canSeeTeam } = access;
  const { labels, orgName } = useOrgLabels(organizationId);
  const timeZone = useOrgTimezoneOrNull(organizationId);
  const { modules, isLoading: modulesLoading } = useOrgModules(organizationId);
  const layout = useQuery(api.dashboardLayouts.get, { organizationId, surface: "relatorios" });
  const boards = useQuery(api.boards.getBoards, { organizationId }) as Named[] | undefined;
  const sources = useQuery(api.leadSources.getLeadSources, { organizationId }) as Named[] | undefined;
  const members = useQuery(api.teamMembers.getTeamMembers, canSeeTeam ? { organizationId } : "skip") as MemberDoc[] | undefined;
  const fields = useQuery(api.fieldDefinitions.getFieldDefinitions, { organizationId }) as FieldDef[] | undefined;
  const ai = useQuery(api.aiSettings.getAiStatus, { organizationId });
  const units = useQuery(api.units.listUnits, modules.units ? { organizationId } : "skip");

  const loading =
    !layout || !timeZone || !boards || !sources || !fields || !ai || modulesLoading || (canSeeTeam && !members) || (modules.units && !units);
  if (loading) {
    return (
      <div className="space-y-4" aria-busy="true" aria-label={t`Carregando relatórios`}>
        <Skeleton className="h-8 w-48" />
        <Skeleton variant="card" className="h-24" />
        <Skeleton variant="card" className="h-64" />
      </div>
    );
  }
  const people = (members ?? []).filter((m) => m.type === "human" && m.removedAt === undefined);
  return (
    <CardDataProvider>
      <ReportsBody
        organizationId={organizationId}
        memberId={access.memberId}
        cohortNote={wantsCohortNote(access)}
        canSeeTeam={canSeeTeam}
        labels={labels}
        orgName={orgName}
        timeZone={timeZone}
        layout={layout}
        facts={{
          modules,
          ai: ai.active,
          members: people.length,
          sources: sources.length,
          // Nenhum cartão por número tem leitura ainda (ver docs/architecture/dashboard.md).
          numbers: 0,
          selectField: selectFields(fields).length > 0,
        }}
        fields={fields}
        lists={{ boards, sources, members: people, units: units ?? [] }}
      />
    </CardDataProvider>
  );
}

export interface ReportsBodyProps {
  organizationId: Id<"organizations">;
  /** Quem está olhando: a nota da conversão é dispensada por pessoa e conta. */
  memberId: string;
  /** A conta usava a Central antes: explica por que a conversão mudou. */
  cohortNote: boolean;
  canSeeTeam: boolean;
  labels: ResolvedLabels;
  orgName: string;
  timeZone: string;
  layout: Pick<Layout, "pages"> & Partial<Layout>;
  facts: AccountFacts;
  /** Campos da conta, para o cartão criado dividir por eles. */
  fields: readonly FieldDef[];
  lists: { boards: Named[]; sources: Named[]; members: Named[]; units: Named[] };
}

const hasCard = (widgetId: string) => getCardComponent(widgetId) !== null;

/** Tudo que depende da URL e da leitura compartilhada. Fica dentro do `CardDataProvider`. */
export function ReportsBody({ organizationId, memberId, cohortNote, canSeeTeam, labels, orgName, timeZone, layout, facts, fields, lists }: ReportsBodyProps) {
  const [params, setParams] = useSearchParams();
  const { now: readAt, updatedAt, isRefreshing, refresh } = useCardData();
  const now = useNow();
  const wide = useMediaQuery("(min-width: 768px)");
  const [noteOpen, setNoteOpen] = useState(() => !isConversionNoteDismissed(memberId));
  const [mode, setMode] = useState<"view" | "edit" | "left">("view");
  /** A página em edição e com o que ela abre: a galeria (página vazia) ou um cartão criado a partir de outra página. */
  const [opening, setOpening] = useState<{ gallery?: boolean; pageId?: string; card?: CreatedCard }>({});
  const [dialog, setDialog] = useState<"create" | "rename" | "delete" | null>(null);
  const [sheets, setSheets] = useState<ReadonlyMap<string, CardSheet>>(new Map());

  // O dia vem do instante da leitura, não do relógio: virar a meia-noite não troca o período sozinho.
  const today = localDayHour(readAt, timeZone).day;
  const choice = readPeriod(params);
  const { from, to } = resolveChoice(choice, today);
  const period = useMemo(() => ({ from, to }), [from, to]);
  const compare = params.get("comparar") !== "0";

  // Um id velho na URL (funil apagado, pessoa de outra conta) não filtra nem quebra a leitura.
  const pick = (key: FilterKey, options: Named[]) => options.find((o) => o._id === params.get(FILTER_PARAM[key]))?._id ?? "";
  const boardId = pick("board", lists.boards);
  const sourceId = pick("source", lists.sources);
  const personId = canSeeTeam ? pick("member", lists.members) : "";
  const unitId = facts.modules.units ? pick("unit", lists.units) : "";
  const cardFilters = useMemo<CardFilters>(
    () => ({
      ...(boardId ? { boardId: boardId as Id<"boards"> } : {}),
      ...(sourceId ? { sourceId: sourceId as Id<"leadSources"> } : {}),
      ...(personId ? { memberId: personId as Id<"teamMembers"> } : {}),
      ...(unitId ? { unitId: unitId as Id<"units"> } : {}),
    }),
    [boardId, sourceId, personId, unitId]
  );

  const applies = (item: LayoutItem, team: boolean) => shownItems([{ ...item, hidden: false }], facts, { canSeeTeam: team, has: hasCard }).length > 0;
  const pages = layout.pages
    .map((page) => ({ page, id: pageId(page), items: shownItems(page.items as CardGridItem[], facts, { canSeeTeam, has: hasCard }) }))
    // Página fixa sem nenhum cartão para esta conta (Unidades sem unidades) não vira aba vazia. A que a pessoa
    // esvaziou escondendo tudo fica: é por ela que se chega ao Personalizar.
    .filter(({ page }) => page.kind !== "builtin" || page.pageKey === undefined || page.items.some((item) => applies(item, canSeeTeam)));
  const wantedPage = requestedPage(params);
  const active = pages.find((p) => p.id === wantedPage) ?? pages[0];

  // Outra pessoa apagou a página durante a edição: sem isto, o Personalizar passaria para a Visão geral em silêncio.
  const gone = mode === "edit" && !pages.some((p) => p.id === opening.pageId);
  useEffect(() => {
    if (!gone) return;
    setMode("left");
    toast.error(t`A página que você editava não está mais disponível. O que não foi salvo se perdeu.`);
  }, [gone]);

  const write = (writes: Record<string, string | null>) =>
    setParams((prev) => writeParams(prev, writes), { replace: true, preventScrollReset: true });
  const goTo = (id: string | undefined) => write({ pagina: id === pages[0]?.id ? null : (id ?? null), aba: null });

  const putSheet = useCallback<ReportsPageValue["putSheet"]>((id, sheet) => {
    setSheets((prev) => {
      if (!sheet && !prev.has(id)) return prev;
      const next = new Map(prev);
      if (sheet) next.set(id, sheet);
      else next.delete(id);
      return next;
    });
  }, []);
  const pageContext = useMemo<ReportsPageValue>(
    () => ({
      compare,
      putSheet,
      // Só quem está na equipe hoje: quem saiu e agente de IA ficam sem link.
      personHref: (id) =>
        canSeeTeam && lists.members.some((m) => m._id === id)
          ? memberSheetPath(id, { now: readAt, period: { preset: "custom", fromDay: from, toDay: to } })
          : undefined,
    }),
    [compare, putSheet, canSeeTeam, lists.members, readAt, from, to]
  );

  const memberWord = labels.member.one;
  const memberWords = labels.member.many;
  const filter = (key: FilterKey, label: string, all: string, value: string, options: Named[]): PageFilter => ({
    key,
    label,
    all,
    value,
    options: options.map((o) => ({ value: o._id, label: o.name })),
  });
  const filters: PageFilter[] = [
    ...(lists.boards.length > 1 ? [filter("board", t`Funil`, t`Todos os funis`, boardId, lists.boards)] : []),
    ...(lists.sources.length > 0 ? [filter("source", t`Origem`, t`Todas as origens`, sourceId, lists.sources)] : []),
    ...(canSeeTeam && lists.members.length > 1
      ? [
          filter(
            "member",
            hasOwnMemberWord(labels) ? capitalizeLabel(memberWord) : t`Pessoa`,
            hasOwnMemberWord(labels) ? phraseByGender(labels.member, { m: t`Todos os ${memberWords}`, f: t`Todas as ${memberWords}` }) : t`Todas as pessoas`,
            personId,
            lists.members
          ),
        ]
      : []),
    ...(facts.modules.units && lists.units.length > 0 ? [filter("unit", t`Unidade`, t`Todas as unidades`, unitId, lists.units)] : []),
  ];

  // Na ordem da página, um por item: antes de todos assentarem, a planilha sairia faltando cartão.
  const bySlot = new Map([...sheets.values()].map((s) => [s.itemKey, s]));
  const sorted = (active?.items ?? []).map((item, i) => bySlot.get(gridItemKey(item, i)));
  const canDownload = sorted.every((s) => s && !s.loading) && sorted.some((s) => s && s.rows.length > 0);

  const download = () => {
    if (!active) return;
    const applied = filters.flatMap((f): CsvCell[][] => (f.value ? [[f.label, f.options.find((o) => o.value === f.value)?.label ?? ""]] : []));
    const rows: CsvCell[][] = [
      [VOCAB.reports.title, orgName],
      [t`Página`, pageTitle(active.page)],
      [t`Período`, period.from, period.to],
      ...applied,
      ...sorted.flatMap((s): CsvCell[][] => (s ? [[], [s.title], ...s.rows, ...s.notes.map((n) => [n])] : [])),
    ];
    const slug = fileSlug(`${VOCAB.reports.title} ${pageTitle(active.page)}`);
    downloadCsv(`${slug}-${period.from}-${period.to}.csv`, toCsv(rows));
  };

  const hasOutcome = active?.items.some((i) => i.widgetId === "lead_outcome") ?? false;
  const manages = !!layout.canSaveOrgDefault;
  if (mode === "edit" && active && !gone) {
    const { page } = active;
    return (
      <ReportsPageProvider value={pageContext}>
        <Suspense fallback={<Skeleton variant="card" className="h-96" />}>
          <PageCustomizer
            key={active.id}
            surface="relatorios"
            page={active.page}
            pageTitle={pageTitle(active.page)}
            canSeeTeam={canSeeTeam}
            targets={manages && page.kind !== "member" ? ["mine", "team"] : ["mine"]}
            // Quem monta uma página da conta monta para todos; salva só para si, os outros a veriam vazia.
            initialTarget={manages && page.kind === "org" && page.source === "org" ? "team" : "mine"}
            card={{ organizationId, period, filters: cardFilters, labels, canSeeTeam, viewerId: memberId as Id<"teamMembers"> }}
            live={new Set(active.items.map(cardIdentity))}
            applies={applies}
            segment={layout.template?.segment}
            offers={(widgetId, team) => applies({ key: widgetId, widgetId, size: "M" }, team)}
            blockedBy={(widgetId, team) => (!team && widgetNeedsTeamAccess(widgetId) ? "team_only" : missingRequirement(widgetId, facts))}
            create={{
              account: { ai: facts.ai, sources: facts.sources, fields },
              pages: pages.map(({ page: p, id }) => ({ id, label: pageTitle(p), items: p.items as LayoutItem[] })),
              pageId: active.id,
              onSend: (pageId, card) => {
                setOpening({ pageId, card });
                goTo(pageId);
              },
            }}
            incoming={opening.pageId === active.id ? opening.card : undefined}
            startInGallery={opening.gallery}
            onExit={() => setMode("left")}
          />
        </Suspense>
      </ReportsPageProvider>
    );
  }
  const customize = (gallery: boolean) => {
    setOpening({ gallery, pageId: active?.id });
    setMode("edit");
  };
  const own: OwnPage | null =
    active?.page.pageKey !== undefined && active.page.kind !== "builtin" && (active.page.kind === "member" || manages)
      ? { pageKey: active.page.pageKey, title: pageTitle(active.page), shared: active.page.kind === "org" }
      : null;
  const closeDialog = () => setDialog(null);
  return (
    <ReportsPageProvider value={pageContext}>
      <ReportsView
        onCustomize={active && (() => customize(false))}
        onAddCards={active && (() => customize(true))}
        focusCustomize={mode === "left"}
        orgName={orgName}
        pages={pages.map(({ page, id }) => ({ id, label: pageTitle(page) }))}
        activePage={active?.id ?? ""}
        onPageChange={goTo}
        onCreatePage={() => setDialog("create")}
        onRenamePage={own ? () => setDialog("rename") : undefined}
        onDeletePage={own ? () => setDialog("delete") : undefined}
        today={today}
        choice={choice}
        range={period}
        onChoiceChange={(next: PeriodChoice) => write(periodWrites(next))}
        compare={compare}
        onCompareChange={(on) => write({ comparar: on ? null : "0" })}
        filters={filters}
        onFilterChange={(key, value) => write({ [FILTER_PARAM[key]]: value || null })}
        updatedAt={updatedAt}
        now={now}
        isRefreshing={isRefreshing}
        onRefresh={refresh}
        onPrint={() => window.print()}
        onDownload={canDownload ? download : undefined}
        downloadBlocked={canDownload ? undefined : sorted.every((s) => s && !s.loading) ? "empty" : "loading"}
        showConversionNote={cohortNote && noteOpen && hasOutcome}
        onDismissNote={() => {
          dismissConversionNote(memberId);
          setNoteOpen(false);
        }}
        wide={wide}
        isEmpty={!active || active.items.length === 0}
      >
        {active && (
          <CardGrid
            key={active.id}
            organizationId={organizationId}
            items={active.items}
            canSeeTeam={canSeeTeam}
            viewerId={memberId as Id<"teamMembers">}
            period={period}
            filters={cardFilters}
            labels={labels}
          />
        )}
      </ReportsView>
      {dialog === "create" && <CreatePageDialog organizationId={organizationId} canShare={manages} onCreated={goTo} onClose={closeDialog} />}
      {dialog === "rename" && own && <RenamePageDialog organizationId={organizationId} page={own} onClose={closeDialog} />}
      {dialog === "delete" && own && <DeletePageDialog organizationId={organizationId} page={own} onClose={closeDialog} onDeleted={() => goTo(undefined)} />}
    </ReportsPageProvider>
  );
}

