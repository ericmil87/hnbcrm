import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useOrgModules } from "@/hooks/useOrgModules";
import { catalogVocab, labelsOf, type CatalogVocab } from "@/lib/catalogItemLabel";

/**
 * The organization's name for a catalog item. With the catalog module off nothing of the catalog is read.
 * A component that already holds `getViewerAccess` uses `catalogVocab(labelsOf(access))` instead.
 */
export function useCatalogVocab(organizationId: Id<"organizations">): CatalogVocab {
  const { modules } = useOrgModules(organizationId);
  const access = useQuery(api.catalog.getViewerAccess, modules.catalog ? { organizationId } : "skip");
  return catalogVocab(labelsOf(access));
}
