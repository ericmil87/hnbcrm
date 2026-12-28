import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { ResolvedLabels } from "../../convex/lib/orgLabels";
import { orgLabels, type OrgLabelsSource } from "@/lib/orgLabels";

/** Nome e palavras da conta, da mesma assinatura que o `AuthLayout` já mantém. */
export function useOrgLabels(organizationId: Id<"organizations">): { labels: ResolvedLabels; orgName: string } {
  const orgs = useQuery(api.organizations.getUserOrganizations) as
    | (OrgLabelsSource & { _id: string; name: string })[]
    | undefined;
  const org = orgs?.find((o) => o._id === organizationId);
  return { labels: orgLabels(org), orgName: org?.name ?? "" };
}
