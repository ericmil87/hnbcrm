import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { safeMetricsTimezone } from "../../convex/lib/metricsRead";
import type { ResolvedLabels } from "../../convex/lib/orgLabels";
import { orgLabels, type OrgLabelsSource } from "@/lib/orgLabels";

/** Nome, palavras e fuso da conta (o fuso com a mesma regra dos relatórios no servidor), da mesma assinatura que o `AuthLayout` já mantém. */
export function useOrgLabels(organizationId: Id<"organizations">): {
  labels: ResolvedLabels;
  orgName: string;
  /** `false` = a conta ainda não chegou: o fuso é provisório. */
  isReady: boolean;
  timeZone: string;
} {
  const orgs = useQuery(api.organizations.getUserOrganizations) as
    | (OrgLabelsSource & { _id: string; name: string; settings?: { timezone?: string } })[]
    | undefined;
  const org = orgs?.find((o) => o._id === organizationId);
  return {
    labels: orgLabels(org),
    orgName: org?.name ?? "",
    isReady: org !== undefined,
    timeZone: safeMetricsTimezone(org?.settings?.timezone),
  };
}
