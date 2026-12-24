import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { shopExtensionOn } from "@/lib/catalogSettingsForm";

/**
 * Is the Shop extension (orders, sales) on for this organization? Same rule as the catalog screen
 * (`shopExtensionOn`). `undefined` while loading: nothing of the extension is shown or read yet.
 * Only for components mounted with the catalog module on.
 */
export function useCatalogShop(organizationId: Id<"organizations">): boolean | undefined {
  const organizations = useQuery(api.organizations.getUserOrganizations, {});
  const settings = useQuery(api.catalogSettings.getSettings, { organizationId });
  if (!organizations || !settings) return undefined;
  const organization = organizations.find((o) => o?._id === organizationId);
  return shopExtensionOn(organization?.settings.catalog?.extensions?.shop, settings.released);
}
