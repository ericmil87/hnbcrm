import { lazy, Suspense } from "react";
import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Spinner } from "@/components/ui/Spinner";
import { LeadCentralSection } from "@/components/inbox/central/LeadCentralSection";
import { AppointmentsBlock } from "@/components/agenda/detail/AppointmentsBlock";
import { LeadContactBlock } from "./LeadContactBlock";
import { LeadOwnerStageBlock } from "./LeadOwnerStageBlock";
import { LeadBasicsBlock } from "./LeadBasicsBlock";
import { LeadCustomFieldsBlock } from "./LeadCustomFieldsBlock";
import { LeadQualificationBlock } from "./LeadQualificationBlock";
import { LeadDocumentsBlock } from "./LeadDocumentsBlock";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { useOrgModules } from "@/hooks/useOrgModules";

const CustomerOrdersBlock = lazy(() =>
  import("@/components/catalog/orders/CustomerOrdersBlock").then((m) => ({ default: m.CustomerOrdersBlock }))
);

interface LeadDetailsTabProps {
  leadId: Id<"leads">;
  organizationId: Id<"organizations">;
}

/** Aba "Detalhes": só carrega o lead e compõe os blocos; cada um salva o que é seu. */
export function LeadDetailsTab({ leadId, organizationId }: LeadDetailsTabProps) {
  const lead = useQuery(api.leads.getLead, { leadId });
  const { modules } = useOrgModules(organizationId);

  if (!lead) {
    return (
      <div className="flex justify-center py-8">
        <Spinner size="md" />
      </div>
    );
  }

  const leadContact = lead.contact as { firstName?: string; lastName?: string; phone?: string } | null | undefined;
  const leadClientName = [leadContact?.firstName, leadContact?.lastName].filter(Boolean).join(" ") || undefined;

  return (
    <div className="p-4 space-y-6">
      {/* Central (opcional por org): unidade, tipo de contato e origem */}
      <LeadCentralSection organizationId={organizationId} lead={lead} />
      <AppointmentsBlock organizationId={organizationId} leadId={leadId} name={leadClientName} phone={leadContact?.phone} />
      {modules.catalog && (
        <ErrorBoundary key={`orders:${leadId}`} fallback={<></>}>
          <Suspense fallback={null}>
            <CustomerOrdersBlock organizationId={organizationId} leadId={leadId} currency={lead.currency} />
          </Suspense>
        </ErrorBoundary>
      )}
      <LeadContactBlock leadId={leadId} organizationId={organizationId} lead={lead} />
      <LeadOwnerStageBlock leadId={leadId} organizationId={organizationId} lead={lead} />
      <LeadBasicsBlock leadId={leadId} lead={lead} />
      <LeadCustomFieldsBlock
        leadId={leadId}
        organizationId={organizationId}
        customFields={(lead.customFields ?? {}) as Record<string, unknown>}
      />
      <LeadQualificationBlock leadId={leadId} lead={lead} />
      <LeadDocumentsBlock leadId={leadId} organizationId={organizationId} />
    </div>
  );
}
