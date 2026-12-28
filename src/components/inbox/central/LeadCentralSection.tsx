import { useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { Id } from "../../../../convex/_generated/dataModel";
import { useOrgModules } from "@/hooks/useOrgModules";
import { useHospitalityInbox } from "@/hooks/useHospitalityInbox";
import { ColorChip } from "./CentralChips";
import {
  attributionSourceMeta,
  contactKindLabel,
  formatStayRange,
  shortId,
  type LeadAttribution,
} from "./centralMeta";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

interface LeadCentralSectionProps {
  organizationId: Id<"organizations">;
  lead: {
    unitId?: Id<"units">;
    contactKind?: string;
    attribution?: LeadAttribution;
    customFields?: Record<string, unknown>;
  };
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-text-muted">{label}</span>
      <span className="min-w-0 break-words text-right text-text-primary">{children}</span>
    </div>
  );
}

/**
 * Bloco da Central no painel do lead: unidade + tipo de contato (módulos
 * units/qualquer) e "Origem" (módulo attribution). Sem módulo, não renderiza.
 */
export function LeadCentralSection({ organizationId, lead }: LeadCentralSectionProps) {
  const { modules, anyEnabled } = useOrgModules(organizationId);
  const units = useQuery(api.units.listUnits, modules.units && lead.unitId ? { organizationId } : "skip");
  const hospitality = useHospitalityInbox(organizationId, modules.central);
  if (!anyEnabled) return null;

  const unit = lead.unitId ? units?.find((u) => u._id === lead.unitId) : undefined;
  const unitName = unit?.name ?? "";
  const attribution = modules.attribution ? lead.attribution : undefined;
  const stay = formatStayRange(lead.customFields?.checkin, lead.customFields?.checkout);
  const guests = lead.customFields?.hospedes;
  const unitChip = modules.units && unit;
  if (!hospitality && !unitChip && !attribution) return null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5">
        {unitChip && (
          <ColorChip name={unit.name} color={unit.color} title={t`Unidade: ${unitName}`} className="max-w-[14rem]" />
        )}
        {hospitality && (
          <span className="inline-flex items-center rounded-full bg-surface-overlay px-2 py-px text-caption font-medium text-text-secondary">
            {contactKindLabel(lead.contactKind)}
          </span>
        )}
        {hospitality && stay && (
          <span className="inline-flex items-center rounded-full bg-semantic-success/10 px-2 py-px text-caption font-medium text-semantic-success tabular-nums">
            {typeof guests === "number" || typeof guests === "string" ? (
              <Trans>Estadia {stay} · {guests} hósp.</Trans>
            ) : (
              <Trans>Estadia {stay}</Trans>
            )}
          </span>
        )}
      </div>

      {attribution && (
        <div>
          <h3 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-text-secondary"><Trans>Origem</Trans></h3>
          <div className="space-y-2 rounded-card bg-surface-sunken p-4 text-sm">
            {(() => {
              const meta = attributionSourceMeta(attribution.source);
              const Icon = meta.icon;
              return (
                <Row label={t`Canal`}>
                  <span className="inline-flex items-center gap-1.5">
                    <Icon size={14} className={meta.tone} aria-hidden />
                    {meta.label}
                  </span>
                </Row>
              );
            })()}
            {(attribution.campaignName || attribution.utmCampaign) && (
              <Row label={t`Campanha`}>{attribution.campaignName ?? attribution.utmCampaign}</Row>
            )}
            {attribution.adHeadline && <Row label={t`Anúncio`}>“{attribution.adHeadline}”</Row>}
            {attribution.utmTerm && <Row label={t`Termo`}>{attribution.utmTerm}</Row>}
            {(attribution.utmSource || attribution.utmMedium) && (
              <Row label={t`UTM`}>{[attribution.utmSource, attribution.utmMedium].filter(Boolean).join(" / ")}</Row>
            )}
            {attribution.ctwaClid && (
              <Row label={t`Clique (ctwa)`}>
                <span className="font-mono text-xs" title={attribution.ctwaClid}>
                  {shortId(attribution.ctwaClid)}
                </span>
              </Row>
            )}
            {attribution.gclid && (
              <Row label={t`Clique (gclid)`}>
                <span className="font-mono text-xs" title={attribution.gclid}>
                  {shortId(attribution.gclid)}
                </span>
              </Row>
            )}
            {attribution.adSourceUrl && /^https?:\/\//i.test(attribution.adSourceUrl) && (
              <Row label={t`Link`}>
                <a
                  href={attribution.adSourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded text-brand-500 hover:text-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-500"
                >
                  <Trans>Ver anúncio</Trans>
                </a>
              </Row>
            )}
            {attribution.capturedAt && (
              <Row label={t`Captado em`}>
                <span className="tabular-nums">
                  {new Date(attribution.capturedAt).toLocaleDateString("pt-BR")}
                </span>
              </Row>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
