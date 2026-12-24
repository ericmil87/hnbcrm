import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "convex/react";
import { useOutletContext } from "react-router";
import { Package } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { AppOutletContext } from "@/components/layout/AuthLayout";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
import { TabPanel, Tabs } from "@/components/ui/Tabs";
import { useOrgModules } from "@/hooks/useOrgModules";
import { usePageTitle } from "@/hooks/usePageTitle";
import { usePermissions } from "@/hooks/usePermissions";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { catalogVocab, labelsOf } from "@/lib/catalogItemLabel";
import { activeCatalogTab, CATALOG_TABS, catalogTabs, shopExtensionOn, type CatalogTab } from "@/lib/catalogSettingsForm";
import { TAB_ROUTES } from "@/lib/routes";
import { enumParam } from "@/lib/searchParamState";
import { VOCAB } from "@/lib/vocab";
import { CatalogIntegrationsTab } from "./CatalogIntegrationsTab";
import { CatalogPairingsTab } from "./CatalogPairingsTab";
import { CatalogProductsTab } from "./CatalogProductsTab";
import { CatalogOrdersTab } from "./orders/CatalogOrdersTab";
import { CatalogProfileTab } from "./profile/CatalogProfileTab";

const tabParam = enumParam(CATALOG_TABS, "produtos");

export function CatalogPage() {
  usePageTitle(VOCAB.catalog.title);
  const { organizationId } = useOutletContext<AppOutletContext>();
  const { modules, isLoading } = useOrgModules(organizationId);
  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  if (!modules.catalog) return <CatalogOff organizationId={organizationId} />;
  return <CatalogContent organizationId={organizationId} />;
}

/** Módulo desligado: o convite para ligar só vale com o catálogo liberado pela plataforma. */
function CatalogOff({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { can } = usePermissions(organizationId);
  const releases = useQuery(api.orgModules.getModuleReleases, { organizationId });
  if (releases === undefined) {
    return (
      <div className="flex justify-center py-16">
        <Spinner size="lg" />
      </div>
    );
  }
  return (
    <EmptyState
      icon={Package}
      title={t`O catálogo está desligado`}
      description={
        releases.catalog
          ? t`Ligue o módulo em Configurações para cadastrar o que você vende.`
          : t`O catálogo ainda não está disponível para esta organização.`
      }
      action={
        releases.catalog && can("settings", "manage")
          ? { label: t`Abrir configurações`, href: `${TAB_ROUTES.settings}?secao=catalog` }
          : undefined
      }
    />
  );
}

function CatalogContent({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { can } = usePermissions(organizationId);
  // Profile and pairings are written with `catalog: manage`; the server says who has it.
  const access = useQuery(api.catalog.getViewerAccess, { organizationId });
  const canEdit = access?.canManage === true;
  const vocab = catalogVocab(labelsOf(access));
  const canSeeOrders = can("inbox", "view_all");
  const organizations = useQuery(api.organizations.getUserOrganizations, {});
  const organization = organizations?.find((o) => o?._id === organizationId);
  const currency = organization?.settings.currency ?? "BRL";
  const settings = useQuery(api.catalogSettings.getSettings, { organizationId });
  // Orders, pairings and profile belong to the shop extension; `undefined` while either read is loading.
  const shop =
    organizations && settings ? shopExtensionOn(organization?.settings.catalog?.extensions?.shop, settings.released) : undefined;
  const tab = useSearchParamState("aba", tabParam);
  const active = activeCatalogTab(tab.value, shop);
  const tabLabels: Record<CatalogTab, string> = {
    produtos: vocab.Many,
    pedidos: t`Pedidos`,
    perfil: t`Perfil`,
    combinacoes: t`Combinações`,
    integracoes: t`Integrações`,
  };

  return (
    <div className="space-y-4">
      <PageHeader title={VOCAB.catalog.title} subtitle={t`O que você vende, com preço e disponibilidade`} />
      <Tabs
        ariaLabel={t`Seções do catálogo`}
        idPrefix="catalogo"
        value={active ?? tab.value}
        onValueChange={(id) => tab.set(id as CatalogTab)}
        items={catalogTabs({ shop, canSeeOrders }).map((id) => ({ id, label: tabLabels[id] }))}
      />
      <TabPanel id={active ?? tab.value} idPrefix="catalogo">
        {active === null ? (
          <div className="flex justify-center py-16">
            <Spinner size="lg" />
          </div>
        ) : active === "produtos" ? (
          <CatalogProductsTab organizationId={organizationId} currency={currency} />
        ) : active === "pedidos" ? (
          canSeeOrders ? (
            <CatalogOrdersTab organizationId={organizationId} currency={currency} />
          ) : (
            <p className="text-sm text-text-secondary"><Trans>Você não tem acesso aos pedidos.</Trans></p>
          )
        ) : active === "perfil" ? (
          <CatalogProfileTab organizationId={organizationId} canEdit={canEdit} />
        ) : active === "combinacoes" ? (
          <CatalogPairingsTab organizationId={organizationId} currency={currency} canEdit={canEdit} />
        ) : (
          <CatalogIntegrationsTab />
        )}
      </TabPanel>
    </div>
  );
}
