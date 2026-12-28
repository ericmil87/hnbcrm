import { Suspense, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Navigate, useLocation, useNavigate, useOutletContext, useSearchParams } from "react-router";
import { AlertTriangle, Lock, SearchX, ShieldAlert } from "lucide-react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { SearchInput } from "@/components/ui/SearchInput";
import { Skeleton } from "@/components/ui/Skeleton";
import { SettingsNavView } from "@/components/settings/SettingsNavView";
import { DEFAULT_SETTINGS_PANEL_ID, SETTINGS_PANELS, VOCABULARY_PANEL_ID } from "@/components/settings/registry";
import { useReportsAccess } from "@/hooks/useReportsAccess";
import { useHotelReports } from "@/hooks/useHospitalityInbox";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useOrgModules } from "@/hooks/useOrgModules";
import { usePageTitle } from "@/hooks/usePageTitle";
import { usePermissions } from "@/hooks/usePermissions";
import { schedulingLockedNotice } from "@/lib/agendaAccess";
import { groupOf, groupSettingsPanels, knownSettingsPanels, resolveSettingsPanelState, visibleSettingsPanels } from "@/lib/settingsNav";
import { searchSettingsPanels } from "@/lib/settingsSearch";
import { PRIVATE_CONTACTS_COPY, PRIVATE_CONTACTS_PANEL_ID, settingsAccess } from "@/lib/privateContactsUi";
import { TAB_ROUTES } from "@/lib/routes";
import { VOCAB } from "@/lib/vocab";
import { api } from "../../convex/_generated/api";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

/** Painel que falhou ao abrir (ex.: pedaço lazy não carregou): só ele quebra, o resto da tela segue. */
function PanelError() {
  return (
    <EmptyState
      icon={AlertTriangle}
      size="sm"
      title={t`Não foi possível abrir esta seção.`}
      description={t`Recarregue a página para tentar de novo.`}
      // Recarrega a página: um pedaço lazy que falhou fica em cache como erro e só um reload o busca de novo.
      action={{ label: t`Tentar de novo`, onClick: () => window.location.reload() }}
    />
  );
}

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
const GENERIC_LABELS: ReadonlySet<string> = new Set(["Visão geral"]);

/** Fallback estático dos painéis lazy (sem spinner piscando). */
function PanelSkeleton() {
  return (
    <Card aria-busy="true">
      <Skeleton className="mb-4 h-6 w-48" />
      <Skeleton className="mb-2 h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </Card>
  );
}

/**
 * Configurações em dois níveis. A URL (`?secao=<painel>`) é o estado: clicar num
 * painel escreve o parâmetro (push). Painéis e grupos vêm de `settings/registry.ts`.
 */
export function Settings() {
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { can } = usePermissions(organizationId);
  const { modules, isLoading: modulesLoading } = useOrgModules(organizationId);
  const isMobile = useMediaQuery("(max-width: 767px)");
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState("");

  // Leve (só o doc da org): decide se "Uso e fatura" aparece (org sem plano não vê).
  const entitlements = useQuery(api.billing.getMyEntitlements, can("settings", "view") ? { organizationId } : "skip");
  const entitlementsLoading = can("settings", "view") && entitlements === undefined;
  const billingMode = entitlements?.mode;

  // Contatos fora do CRM com o módulo desligado: o painel pessoal continua enquanto houver contatos para devolver.
  // Com o módulo ligado ele já aparece, então a leitura nem acontece.
  const myIgnored = useQuery(api.ignoredChats.listMyIgnoredChats, !modulesLoading && !modules.privateContacts ? { organizationId } : "skip");
  const hasPrivateContacts = (myIgnored ?? []).some((g) => g.rows.length > 0);

  // Módulo que a plataforma precisa liberar: só quem pode ligar pergunta, e só enquanto está desligado.
  const releases = useQuery(
    api.orgModules.getModuleReleases,
    !modulesLoading && !modules.catalog && can("settings", "manage") ? { organizationId } : "skip"
  );
  const catalogReleased = releases?.catalog === true;

  // Interruptor dos relatórios novos: só quem pode gerenciar pergunta (é quem veria "Palavras do seu negócio").
  const reportsAccess = useReportsAccess(can("settings", "manage") ? organizationId : null);
  const reportsEnabled = reportsAccess?.enabled === true;

  // Só quem não administra depende disto (a seção de unidades e departamentos).
  const hotelReports = useHotelReports(organizationId, modules.central && !can("settings", "manage"));

  const ctx = useMemo(
    () => ({ can, modules, billingMode, hasPrivateContacts, catalogReleased, reportsEnabled, hotelReports }),
    [can, modules, billingMode, hasPrivateContacts, catalogReleased, reportsEnabled, hotelReports]
  );
  const visible = useMemo(() => visibleSettingsPanels(ctx), [ctx]);
  // Param desconhecido: lista (celular) ou `general` (desktop), sem erro.
  const { panel: resolved, denied, requested } = resolveSettingsPanelState(searchParams.get("secao"), visible, knownSettingsPanels(ctx));
  const active =
    resolved ?? (isMobile ? null : (visible.find((p) => p.id === DEFAULT_SETTINGS_PANEL_ID) ?? visible.find((p) => p.Component) ?? null));

  // Rótulo genérico ("Visão geral") ganha o grupo na frente: "Atendente IA · Visão geral".
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
  const panelTitle = active && can("settings", "view") ? (GENERIC_LABELS.has(active.label) ? `${groupOf(active).label} · ${active.label}` : active.label) : null;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
  usePageTitle(panelTitle ? `${VOCAB.settings.title} · ${panelTitle}` : VOCAB.settings.title);

  // Quem atende sem `settings:view` só abre a lista pessoal de Contatos fora do CRM (menu ⋯ da lista de Conversas).
  const personalPanel = visible.find((p) => p.id === PRIVATE_CONTACTS_PANEL_ID);
  const canViewSettings = can("settings", "view");
  const secao = searchParams.get("secao");
  const access = settingsAccess({ canView: canViewSettings, secao, personalVisible: !!personalPanel?.Component });
  if (!canViewSettings && secao === PRIVATE_CONTACTS_PANEL_ID && (modulesLoading || (!modules.privateContacts && myIgnored === undefined))) {
    // Ainda não dá para saber se o painel está visível: sem o aviso de "sem permissão" piscando.
    return (
      <div className="space-y-4">
        <PageHeader title={PRIVATE_CONTACTS_COPY.name} back={{ onClick: () => navigate(TAB_ROUTES.inbox, { replace: true }) }} />
        <PanelSkeleton />
      </div>
    );
  }
  if (access === "personalOnly" && personalPanel?.Component) {
    const Personal = personalPanel.Component;
    // Sempre volta às Conversas (um link direto não tem histórico para voltar).
    return (
      <div className="space-y-4">
        <PageHeader title={personalPanel.label} back={{ onClick: () => navigate(TAB_ROUTES.inbox) }} />
        <ErrorBoundary resetKey={personalPanel.id} fallback={<PanelError />}>
          <Suspense fallback={<PanelSkeleton />}>
            <Personal organizationId={organizationId} />
          </Suspense>
        </ErrorBoundary>
      </div>
    );
  }

  if (access === "denied") {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-20">
        <ShieldAlert size={48} className="text-text-muted" />
        <p className="text-text-secondary text-sm"><Trans>Você não tem permissão para acessar as configurações.</Trans></p>
      </div>
    );
  }

  // Push: o "voltar" do navegador retorna à lista. Params de outro painel (ex.: `meta`) não acompanham.
  const select = (id: string) => {
    const panel = SETTINGS_PANELS.find((p) => p.id === id);
    if (panel?.href) return navigate(panel.href);
    setSearchParams({ secao: id }, { state: { fromList: true } });
  };
  const goBack = () => {
    if ((location.state as { fromList?: boolean } | null)?.fromList) navigate(-1);
    else setSearchParams({}, { replace: true });
  };

  if (active?.href) return <Navigate to={active.href} replace />;

  // Módulos ainda carregando: `central` pareceria invisível e cairia noutro painel por um instante.
  // O mesmo vale para o catálogo aberto por link: sem saber da liberação, o aviso de permissão piscaria.
  const catalogOff = secao === "catalog" && !modules.catalog && can("settings", "manage");
  // Link direto para as palavras: esperar o interruptor, para não abrir outro painel por um instante.
  const vocabularyPending = secao === VOCABULARY_PANEL_ID && can("settings", "manage") && reportsAccess === undefined;
  if (modulesLoading || entitlementsLoading || vocabularyPending || (catalogOff && releases === undefined)) {
    return (
      <div className="space-y-4">
        <PageHeader title={VOCAB.settings.title} />
        <PanelSkeleton />
      </div>
    );
  }

  const Panel = active?.Component;
  const requestedLabel = requested?.label ?? "";
  const activeLabel = active?.label;
  // Para quem administra, o catálogo oculto é falta de liberação da plataforma, não de permissão.
  const notice =
    !denied || !requested
      ? null
      : catalogOff && releases?.catalog === false
        ? t`O catálogo ainda não está disponível para esta organização.`
        : (schedulingLockedNotice(requested, modules, can) ?? t`Você não tem permissão para abrir «${requestedLabel}».`);
  const navItems = (panels: typeof visible) =>
    groupSettingsPanels(panels.map((p) => (reportsEnabled && p.newReportsDescription ? { ...p, description: p.newReportsDescription } : p)));

  if (isMobile && !active) {
    const found = searchSettingsPanels(visible, query);
    return (
      <div className="space-y-4">
        <PageHeader title={VOCAB.settings.title} />
        <SearchInput value={query} onValueChange={setQuery} placeholder={t`Buscar nas configurações`} ariaLabel={t`Buscar nas configurações`} />
        {found.length === 0 ? (
          <EmptyState icon={SearchX} size="sm" title={VOCAB.settings.empty.title} description={VOCAB.settings.empty.hint} />
        ) : (
          <SettingsNavView groups={navItems(found)} active={null} onSelect={select} variant="list" />
        )}
      </div>
    );
  }

  const body = Panel && (
    <div className="space-y-4">
      {notice && active && (
        <p role="status" className="flex items-center gap-2 rounded-lg border border-border bg-surface-sunken p-3 text-sm text-text-secondary">
          <Lock size={14} className="shrink-0" aria-hidden="true" />
          {notice} <Trans>Mostrando {activeLabel}.</Trans>
        </p>
      )}
      <ErrorBoundary resetKey={active.id} fallback={<PanelError />}>
        <Suspense fallback={<PanelSkeleton />}>
          <Panel key={active.id} organizationId={organizationId} />
        </Suspense>
      </ErrorBoundary>
    </div>
  );

  if (isMobile) {
    return (
      <div className="space-y-4">
        <PageHeader title={panelTitle!} back={{ onClick: goBack }} />
        {body}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title={VOCAB.settings.title} />
      <div className="grid grid-cols-[14rem_minmax(0,1fr)] items-start gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <SettingsNavView groups={navItems(visible)} active={active?.id ?? null} onSelect={select} />
        <div className="min-w-0">{body}</div>
      </div>
    </div>
  );
}
