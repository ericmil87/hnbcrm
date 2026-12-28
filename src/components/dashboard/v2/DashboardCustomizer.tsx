import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { t } from "@lingui/core/macro";
import { getCardComponent } from "@/components/cards/registry";
import { PageCustomizer, type CustomizeTarget, type PageCustomizerProps } from "@/components/customize/PageCustomizer";
import type { LayoutPage, LayoutResult } from "@/components/customize/useLayoutQuery";
import { selectFields } from "@/components/reports/cards/data";
import { useOrgModules } from "@/hooks/useOrgModules";
import { usePermissions } from "@/hooks/usePermissions";
import { layerOf, needsReportsModule } from "@/lib/dashboardV2";
import { cardIdentity, type GalleryBlock, type LayoutItem } from "@/lib/layoutDraft";
import { seesWholeOrgRole } from "@/lib/memberScopeUi";
import { missingRequirement, shownItems, type AccountFacts } from "@/lib/reportsScreen";
import { VOCAB } from "@/lib/vocab";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { widgetNeedsTeamAccess, type WidgetId } from "../../../../convex/lib/widgetCatalog";
import { layerLabel } from "./DashboardV2View";
import { useAccountFacts, useViewerFacts } from "./useAccountFacts";
import type { DashboardItem } from "./useDashboardLayout";

/**
 * Tudo que a conta tem (IA, origens, campos), para a galeria não oferecer cartão que nasceria vazio e o padrão de
 * outro papel seguir a mesma regra. Cadastro, não número; lido só quando um dos dois é aberto.
 */
function useAllAccountFacts(organizationId: Id<"organizations">, on: boolean, people: number): { facts?: AccountFacts; scoped: boolean } {
  const args = on ? { organizationId } : "skip";
  const viewer = useViewerFacts(organizationId);
  const { modules, isLoading } = useOrgModules(on ? organizationId : null);
  const ai = useQuery(api.aiSettings.getAiStatus, args);
  const sources = useQuery(api.leadSources.getLeadSources, args);
  const fields = useQuery(api.fieldDefinitions.getFieldDefinitions, args) as Parameters<typeof selectFields>[0] | undefined;
  if (!on || isLoading || !ai || !sources || !fields) return { scoped: false };
  return {
    scoped: modules.memberScope,
    // `numbers: 0`: nenhum cartão por número tem leitura ainda, como em Relatórios.
    facts: { ...viewer, modules, ai: ai.active, members: people, sources: sources.length, numbers: 0, selectField: selectFields(fields).length > 0 },
  };
}

export interface DashboardCustomizerProps {
  layout: LayoutResult;
  page: LayoutPage;
  card: PageCustomizerProps["card"];
  /** Os cartões que estavam na tela. */
  shown: readonly DashboardItem[];
  people: number;
  reportsOn: boolean;
  onExit: () => void;
}

/** O modo Personalizar com as regras do Painel: pessoas na equipe, módulo Relatórios e carteira. */
export function DashboardCustomizer({ layout, page, card, shown, people, reportsOn, onExit }: DashboardCustomizerProps) {
  const [accountNeeded, setAccountNeeded] = useState(false);
  const { can, role } = usePermissions(card.organizationId);
  const { facts, scoped } = useAllAccountFacts(card.organizationId, accountNeeded, people);
  // Os escondidos também: mostrar de novo um cartão que a página não desenha não adiantaria.
  const { items, orgItems, orgTemplateItems } = page;
  const saved = useMemo(() => [items, orgItems, orgTemplateItems].flatMap((list) => list ?? []).map(({ widgetId }) => ({ widgetId })), [items, orgItems, orgTemplateItems]);
  const savedFacts = useAccountFacts(card.organizationId, saved);
  // As consultas de Relatórios recusam quem não vê relatórios e quem só vê a própria carteira. No padrão de quem
  // atende vale o que ELE pode ler: com a Carteira por responsável ligada, nada disso, seja quem for que edita.
  const readsReports = (canSeeTeam: boolean, forAccount: boolean) =>
    reportsOn && (forAccount && !canSeeTeam ? !scoped : can("reports", "view") && !(scoped && !seesWholeOrgRole(role)));

  // A regra da página: o cartão que a conta não atende fica fora da edição, e no rascunho, que o devolve ao salvar.
  const applies = (item: LayoutItem, canSeeTeam: boolean) =>
    shownItems([{ ...item, hidden: false }], facts ?? { ...savedFacts, members: people }, { canSeeTeam, has: (id) => reportsOn || !needsReportsModule(id) }).length > 0;
  const blockedBy = (id: WidgetId, canSeeTeam: boolean, forAccount: boolean): GalleryBlock | null => {
    if (!facts) return null;
    if (!canSeeTeam && widgetNeedsTeamAccess(id)) return "team_only";
    if (needsReportsModule(id) && !readsReports(canSeeTeam, forAccount)) return reportsOn ? "permission" : "reports_off";
    return missingRequirement(id, facts);
  };
  const savable = layout.canSaveOrgDefaultByRole;
  const targets: CustomizeTarget[] = ["mine", ...(savable?.gestor ? (["gestor"] as const) : []), ...(savable?.atendente ? (["atendente"] as const) : [])];

  return (
    <PageCustomizer
      surface="painel"
      page={page}
      pageTitle={VOCAB.dashboard.title}
      canSeeTeam={layout.canSeeTeam}
      targets={targets}
      card={card}
      live={new Set(shown.map(cardIdentity))}
      applies={applies}
      offers={
        facts &&
        ((id: WidgetId, canSeeTeam: boolean, forAccount: boolean) =>
          getCardComponent(id) !== null &&
          applies({ key: id, widgetId: id, size: "M" }, canSeeTeam) &&
          (readsReports(canSeeTeam, forAccount) || !needsReportsModule(id)))
      }
      blockedBy={blockedBy}
      captionOf={(item) => {
        const tab = layerLabel(layerOf(item.widgetId));
        return t`Aba ${tab}`;
      }}
      onAccountNeeded={() => setAccountNeeded(true)}
      onExit={onExit}
    />
  );
}
