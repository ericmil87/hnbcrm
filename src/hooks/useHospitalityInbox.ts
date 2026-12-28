import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";

/**
 * A conta vê os textos de hotel na conversa? (regra em `convex/lib/hospitalityInbox.ts`). Lê a lista de contas que o
 * `AppShell` já assina. Campo ausente (backend antigo, ou ainda carregando) = sim, como antes.
 */
export function useHospitalityInbox(organizationId: Id<"organizations">, enabled: boolean): boolean {
  const orgs = useQuery(api.organizations.getUserOrganizations, enabled ? {} : "skip") as
    | { _id: string; hospitalityInbox?: boolean }[]
    | undefined;
  return orgs?.find((o) => o._id === organizationId)?.hospitalityInbox !== false;
}
